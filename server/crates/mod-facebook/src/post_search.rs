//! Tìm bài đăng của một Fanpage để gắn vào luật bình luận (`GET /facebook/pages/:id/posts?q=&limit=`). Graph không có tìm theo
//! chữ: lấy tối đa [`MAX_SCAN`] bài gần nhất của Page (kể cả bài đăng thẳng trên Facebook, không qua Trinity) rồi lọc `q` ở máy
//! chủ, không phân biệt hoa thường và dấu tiếng Việt. Chỉ ĐỌC; không giữ kết nối DB khi gọi Graph.

// AppError của kernel là kiểu lỗi chung của service; giữ nguyên, không bọc Box (như `pages`, `routes`).
#![allow(clippy::result_large_err)]

use std::collections::HashSet;

use serde::Serialize;
use trinity_kernel::error::{AppError, HttpError};
use trinity_kernel::vi::{fold_vi, trim_js};

use crate::comments::explain_graph;
use trinity_db::{CompanyRef, Db};

use crate::config::Env;
use crate::graph::{GraphApiError, GraphClient, GraphPost, PageCursor};
use crate::pages;

/// Số bài gần nhất tối đa được quét mỗi lần tìm.
pub const MAX_SCAN: usize = 100;
/// Bài mỗi lần gọi Graph.
const PER_CALL: u32 = 50;
pub const MAX_Q_CHARS: usize = 100;
pub const DEFAULT_LIMIT: usize = 20;
pub const MAX_LIMIT: usize = MAX_SCAN;

/// Tham số đã kiểm: `q` rỗng = bài mới nhất.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PostSearch {
    pub q: String,
    pub limit: usize,
}

impl PostSearch {
    /// `q` dài quá [`MAX_Q_CHARS`] ký tự hoặc `limit` không phải số nguyên 1..=[`MAX_LIMIT`] ⇒ 400.
    pub fn from_params(q: Option<&str>, limit: Option<&str>) -> Result<Self, AppError> {
        let q = trim_js(q.unwrap_or("")).to_owned();
        if q.chars().count() > MAX_Q_CHARS {
            return Err(HttpError::bad_request(format!("Từ khoá tìm bài tối đa {MAX_Q_CHARS} ký tự")).into());
        }
        let limit = match limit.map(trim_js).filter(|l| !l.is_empty()) {
            None => DEFAULT_LIMIT,
            Some(l) => l
                .parse::<usize>()
                .ok()
                .filter(|n| (1..=MAX_LIMIT).contains(n))
                .ok_or_else(|| HttpError::bad_request(format!("limit phải là số từ 1 đến {MAX_LIMIT}")))?,
        };
        Ok(Self { q, limit })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PostSearchResult {
    /// Bài khớp, mới đến cũ (`id` là `<page>_<post>`, đúng dạng `post_id` của luật bình luận).
    pub data: Vec<GraphPost>,
    /// Số bài đã quét (không phải số bài khớp).
    pub scanned: usize,
    /// Facebook còn bài cũ hơn phần đã quét.
    pub has_more: bool,
}

/// Lọc theo `q` (rỗng = giữ hết), giữ thứ tự mới đến cũ, cắt `limit`.
pub fn filter_posts(posts: &[GraphPost], q: &str, limit: usize) -> Vec<GraphPost> {
    let needle = fold_vi(q);
    posts
        .iter()
        .filter(|p| needle.is_empty() || fold_vi(&p.message).contains(&needle))
        .take(limit)
        .cloned()
        .collect()
}

/// Câu tiếng Việt cho lỗi Graph: thiếu quyền hoặc token hỏng ⇒ 422 (kết nối lại Fanpage), lỗi khác ⇒ 502.
async fn graph_failure(db: &Db, company: CompanyRef, e: &GraphApiError, page_id: &str) -> AppError {
    let msg = explain_graph(db, company, e, page_id, "tải bài viết của Fanpage").await;
    let status = if e.is_permission_error() || e.is_token_error() {
        422
    } else {
        502
    };
    HttpError::new(status, msg).into()
}

/// Fanpage cần tìm: id trong DB (REST) hoặc id của Facebook (tool AI).
#[derive(Debug, Clone, Copy)]
pub enum PageKey<'a> {
    Id(i32),
    FacebookId(&'a str),
}

pub async fn search(
    db: &Db,
    env: &Env,
    graph: &GraphClient,
    company: CompanyRef,
    key: PageKey<'_>,
    params: &PostSearch,
) -> Result<PostSearchResult, AppError> {
    // Bước DB xong (kết nối trả về pool) rồi mới gọi Graph.
    let (page, token) = {
        let mut conn = db
            .tenant(company)
            .await
            .map_err(AppError::internal)?
            .acquire()
            .await
            .map_err(AppError::internal)?;
        match key {
            PageKey::Id(id) => pages::active_token_by_id(&mut conn, env, id).await?,
            PageKey::FacebookId(fb) => pages::active_page_with_token(&mut conn, env, fb)
                .await?
                .ok_or_else(|| HttpError::bad_request("Fanpage chưa kết nối hoặc đã tắt"))?,
        }
    };
    let mut all: Vec<GraphPost> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut after: Option<PageCursor> = None;
    let mut has_more;
    // Trần số lần gọi: Facebook trả trang rỗng mà vẫn có `paging.next` không được làm vòng lặp chạy mãi.
    let mut calls = 0;
    loop {
        calls += 1;
        let (batch, next) = match graph
            .list_page_posts(&page.page_id, &token, after.as_ref(), PER_CALL)
            .await
        {
            Ok(r) => r,
            Err(e) => return Err(graph_failure(db, company, &e, &page.page_id).await),
        };
        // Phân trang theo thời gian có thể lặp bài ở mép hai trang: khử trùng theo id, giữ thứ tự.
        all.extend(batch.into_iter().filter(|p| seen.insert(p.id.clone())));
        has_more = next.is_some();
        // Dừng khi hết trang, đủ trần quét, hết lượt gọi, hoặc đã đủ bài khớp để trả.
        let enough = filter_posts(&all, &params.q, params.limit).len() >= params.limit;
        match next {
            Some(c) if all.len() < MAX_SCAN && calls <= MAX_SCAN / PER_CALL as usize && !enough => after = Some(c),
            _ => break,
        }
    }
    has_more |= all.len() > MAX_SCAN;
    all.truncate(MAX_SCAN);
    Ok(PostSearchResult {
        data: filter_posts(&all, &params.q, params.limit),
        scanned: all.len(),
        has_more,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(id: &str, msg: Option<&str>) -> GraphPost {
        GraphPost {
            id: id.into(),
            message: msg.unwrap_or_default().to_owned(),
            ..GraphPost::default()
        }
    }

    #[test]
    fn tham_so_hop_le_va_khong_hop_le() {
        let ok = PostSearch::from_params(Some("  giá  "), None).unwrap();
        assert_eq!((ok.q.as_str(), ok.limit), ("giá", DEFAULT_LIMIT));
        assert_eq!(PostSearch::from_params(None, Some("100")).unwrap().limit, 100);
        for bad in ["0", "101", "-1", "abc", "1.5"] {
            let e = PostSearch::from_params(None, Some(bad)).unwrap_err();
            assert_eq!(e.response(true).0, 400, "limit={bad}");
        }
        let long = "a".repeat(MAX_Q_CHARS + 1);
        assert_eq!(
            PostSearch::from_params(Some(&long), None).unwrap_err().response(true).0,
            400
        );
        assert!(PostSearch::from_params(Some(&"đ".repeat(MAX_Q_CHARS)), None).is_ok());
    }

    #[test]
    fn loc_khong_phan_biet_hoa_thuong_va_dau() {
        let posts = [
            post("1_1", Some("KHUYẾN MÃI Tết đồng giá")),
            post("1_2", None),
            post("1_3", Some("Tuyển dụng nhân viên")),
            post("1_4", Some("khuyen mai thang 12")),
        ];
        let hit = filter_posts(&posts, "khuyến mãi", 10);
        assert_eq!(hit.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), ["1_1", "1_4"]);
        assert_eq!(filter_posts(&posts, "ĐỒNG GIÁ", 10).len(), 1);
        assert_eq!(
            filter_posts(&posts, "", 10).len(),
            4,
            "q rỗng = bài mới nhất, kể cả bài không chữ"
        );
        assert_eq!(filter_posts(&posts, "", 2).len(), 2);
        assert!(filter_posts(&posts, "xyz", 10).is_empty());
        assert_eq!(filter_posts(&posts, "", 10)[1].message, "");
    }
}
