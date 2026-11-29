//! Bộ lọc Nhân viên của màn Tổng quan (chuyển từ `dashboard-overview.filter.ts`). Mô hình mới không còn cây quản lý: chỉ
//! `user_id` có tác dụng; `dept_head_id`/`team_lead_id` vẫn được nhận nhưng bị bỏ qua. Mọi thành viên dùng được bộ lọc.

use crate::{Actor, R, Who};
use serde_json::Value;
use sqlx::PgConnection;

/// `DashboardFilterQuery` đã qua K15: ba mã tuỳ chọn.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Filter {
    pub dept_head_id: Option<i64>,
    pub team_lead_id: Option<i64>,
    pub user_id: Option<i64>,
}

impl Filter {
    pub fn from_validated(v: &Value) -> Self {
        let id = |k: &str| v.get(k).and_then(Value::as_i64);
        Self {
            dept_head_id: id("dept_head_id"),
            team_lead_id: id("team_lead_id"),
            user_id: id("user_id"),
        }
    }

    fn any(&self) -> bool {
        self.user_id.is_some()
    }
}

pub fn can_use_filter(_actor: &Actor) -> bool {
    true
}

/// Phần của khoá cache theo bộ lọc (`''` khi người gọi không dùng được bộ lọc).
pub fn cache_key(actor: &Actor, f: &Filter) -> String {
    if !can_use_filter(actor) {
        return String::new();
    }
    format!("0.0.{}", f.user_id.unwrap_or(0))
}

fn intersect(a: &[i32], b: &[i32]) -> Vec<i32> {
    a.iter().copied().filter(|x| b.contains(x)).collect()
}

/// `resolveFilterUserIds`: danh sách người dùng cần lọc; `None` khi không lọc.
pub async fn resolve_ids(_conn: &mut PgConnection, actor: &Actor, f: &Filter) -> R<Option<Vec<i32>>> {
    if !can_use_filter(actor) || !f.any() {
        return Ok(None);
    }
    // Mã ngoài miền i32 không thể là người dùng nào ⇒ khớp rỗng.
    Ok(Some(
        f.user_id.and_then(|u| i32::try_from(u).ok()).into_iter().collect(),
    ))
}

/// `composeScope`: phạm vi của người gọi giao với bộ lọc.
pub fn compose(owner: &Who, filter: Option<&[i32]>) -> Who {
    match (owner, filter) {
        (o, None) => o.clone(),
        (Who::All, Some(f)) => Who::Ids(f.to_vec()),
        (Who::Ids(o), Some(f)) => Who::Ids(intersect(o, f)),
    }
}

/// Điều kiện SQL `(assigned_to = ANY | created_by_id = ANY)` của khách, hoặc `TRUE` với `All`.
pub fn contact_scope_sql(alias: &str, owner: &Who, ids_param: usize) -> String {
    match owner {
        Who::All => "TRUE".to_owned(),
        Who::Ids(_) => {
            format!("({alias}.assigned_to = ANY(${ids_param}) OR {alias}.created_by_id = ANY(${ids_param}))")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn giao() {
        assert_eq!(compose(&Who::All, Some(&[5, 6])), Who::Ids(vec![5, 6]));
        assert_eq!(compose(&Who::Ids(vec![1, 2, 3]), Some(&[3, 9])), Who::Ids(vec![3]));
        assert_eq!(compose(&Who::Ids(vec![1]), None), Who::Ids(vec![1]));
        assert_eq!(intersect(&[1, 2, 3], &[2, 3, 4]), [2, 3]);
    }
}
