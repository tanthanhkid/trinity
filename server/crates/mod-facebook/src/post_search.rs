//! Tìm bài đăng của một Fanpage để gắn vào luật bình luận (`GET /facebook/pages/:id/posts?q=&limit=`). Graph không có tìm theo
//! chữ: lấy tối đa [`MAX_SCAN`] bài gần nhất của Page (kể cả bài đăng thẳng trên Facebook, không qua Trinity) rồi lọc `q` ở máy
//! chủ, không phân biệt hoa thường và dấu tiếng Việt. Chỉ ĐỌC; không giữ kết nối DB khi gọi Graph.

// AppError của kernel là kiểu lỗi chung của service; giữ nguyên, không bọc Box (như `pages`, `routes`).
#![allow(clippy::result_large_err)]

use serde::Serialize;
use trinity_kernel::error::{AppError, HttpError};
use trinity_kernel::vi::{fold_vi, trim_js};

use crate::comments::explain_graph;
use trinity_db::{CompanyRef, Db};

use crate::config::Env;
use crate::graph::{GraphApiError, GraphClient, GraphPost};
use crate::pages;

/// Số bài gần nhất tối đa được quét mỗi lần tìm.
pub const MAX_SCAN: usize = 100;
/// Bài mỗi lần gọi Graph.
const PER_CALL: u32 = 50;
pub const MAX_Q_CHARS: usize = 100;
pub const DEFAULT_LIMIT: usize = 20;
pub const MAX_LIMIT: usize = 50;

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

/// Một bài trong kết quả. `id` là `<page>_<post>`, đúng dạng `post_id` của luật bình luận.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PostHit {
    pub id: String,
    pub message: String,
    pub created_time: Option<String>,
    pub permalink_url: Option<String>,
    pub picture_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PostSearchResult {
    pub data: Vec<PostHit>,
    /// Số bài đã quét (không phải số bài khớp).
    pub scanned: usize,
    /// Facebook còn bài cũ hơn phần đã quét.
    pub has_more: bool,
}

/// Lọc theo `q` (rỗng = giữ hết), giữ thứ tự mới đến cũ, cắt `limit`.
pub fn filter_posts(posts: &[GraphPost], q: &str, limit: usize) -> Vec<PostHit> {
    let needle = fold_vi(q);
    posts
        .iter()
        .filter(|p| needle.is_empty() || fold_vi(p.message.as_deref().unwrap_or("")).contains(&needle))
        .take(limit)
        .map(|p| PostHit {
            id: p.id.clone(),
            message: p.message.clone().unwrap_or_default(),
            created_time: p.created_time.clone(),
            permalink_url: p.permalink_url.clone(),
            picture_url: p.full_picture.clone(),
        })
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
    let mut after: Option<String> = None;
    let mut has_more = false;
    loop {
        let (batch, next) = match graph
            .list_page_posts(&page.page_id, &token, after.as_deref(), PER_CALL)
            .await
        {
            Ok(r) => r,
            Err(e) => return Err(graph_failure(db, company, &e, &page.page_id).await),
        };
        all.extend(batch);
        match next {
            None => break,
            Some(c) if all.len() >= MAX_SCAN => {
                has_more = !c.is_empty();
                break;
            }
            Some(c) => after = Some(c),
        }
    }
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
            message: msg.map(str::to_owned),
            ..GraphPost::default()
        }
    }

    #[test]
    fn tham_so_hop_le_va_khong_hop_le() {
        let ok = PostSearch::from_params(Some("  giá  "), None).unwrap();
        assert_eq!((ok.q.as_str(), ok.limit), ("giá", DEFAULT_LIMIT));
        assert_eq!(PostSearch::from_params(None, Some("50")).unwrap().limit, 50);
        for bad in ["0", "51", "-1", "abc", "1.5"] {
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
