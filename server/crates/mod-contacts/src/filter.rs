//! Bộ lọc dùng chung của `GET /contacts` và `GET /contacts/export` (`build-contact-list-where.helper.ts`).
//!
//! Điều kiện ghép bằng `AND` của: chưa xoá, rồi từng bộ lọc giao diện (mọi thành viên thấy toàn bộ khách của tổ chức).

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, QueryBuilder};
use trinity_kernel::vi::{SQL_FOLD_FROM, SQL_FOLD_TO, fold_contains, trim_js};
use trinity_kernel::vn_time::{is_date_only, vn_to_utc};

use crate::MIN_MASKED_PHONE_SEARCH_DIGITS;

/// Bộ lọc của danh sách (đã qua K15). Số `0` coi như không lọc (như `if (filters.source_id)` của TS).
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct ContactFilters {
    #[serde(default)]
    pub source_id: Option<i32>,
    /// `facebook_pages.id`: chỉ khách đến từ Page đó.
    #[serde(default)]
    pub source_page_id: Option<i32>,
    #[serde(default)]
    pub stage_id: Option<i32>,
    #[serde(default)]
    pub contact_status_id: Option<i32>,
    #[serde(default)]
    pub team_id: Option<i32>,
    #[serde(default)]
    pub assigned_to: Option<i32>,
    #[serde(default)]
    pub project_id: Option<i32>,
    #[serde(default)]
    pub team_lead_id: Option<i32>,
    #[serde(default)]
    pub dept_head_id: Option<i32>,
    #[serde(default)]
    pub creator_id: Option<i32>,
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub created_from: Option<String>,
    #[serde(default)]
    pub created_to: Option<String>,
    /// `hot` | `warm` | `cold` | `unscored`.
    #[serde(default)]
    pub lead_label: Option<String>,
}

/// Điều kiện đã giải xong, sẵn sàng ghép vào truy vấn.
#[derive(Debug, Clone)]
pub struct ContactWhere {
    filters: ContactFilters,
    phone_open: bool,
    created_from: Option<DateTime<Utc>>,
    created_to: Option<DateTime<Utc>>,
}

impl ContactWhere {
    /// Chuỗi nhận dạng điều kiện (bộ lọc đã giải), làm khoá cache đếm.
    pub fn cache_key(&self) -> String {
        format!(
            "{:?}|{}|{:?}|{:?}",
            self.filters, self.phone_open, self.created_from, self.created_to
        )
    }

    /// Ghép điều kiện (không gồm từ khoá `WHERE`) vào truy vấn trên bảng `contacts` KHÔNG đặt bí danh.
    pub fn push(&self, qb: &mut QueryBuilder<Postgres>) {
        self.push_with(qb, "");
    }

    /// Như [`Self::push`] cho truy vấn đặt bí danh `c` cho `contacts`.
    pub fn push_aliased(&self, qb: &mut QueryBuilder<Postgres>) {
        self.push_with(qb, "c.");
    }

    fn push_with(&self, qb: &mut QueryBuilder<Postgres>, a: &str) {
        qb.push(format!("{a}deleted_at IS NULL"));
        let f = &self.filters;
        for (col, v) in [
            ("source_id", f.source_id),
            ("source_page_id", f.source_page_id),
            ("stage_id", f.stage_id),
            ("contact_status_id", f.contact_status_id),
            ("team_id", f.team_id),
            ("assigned_to", f.assigned_to),
        ] {
            if let Some(v) = v.filter(|v| *v != 0) {
                qb.push(format!(" AND {a}{col} = ")).push_bind(v);
            }
        }
        if let Some(v) = f.project_id.filter(|v| *v != 0) {
            qb.push(format!(" AND {a}project_id = ")).push_bind(v);
        }
        if let Some(v) = f.creator_id.filter(|v| *v != 0) {
            qb.push(format!(" AND {a}created_by_id = ")).push_bind(v);
        }
        if let Some(search) = f.search.as_deref().filter(|s| !s.is_empty()) {
            qb.push(" AND ");
            self.push_search(qb, search, a);
        }
        match f.lead_label.as_deref().filter(|l| !l.is_empty()) {
            Some("unscored") => {
                qb.push(format!(" AND {a}lead_label IS NULL"));
            }
            Some(l) => {
                qb.push(format!(" AND {a}lead_label = ")).push_bind(l.to_owned());
            }
            None => {}
        }
        if let Some(t) = self.created_from {
            qb.push(format!(" AND {a}created_at >= ")).push_bind(t);
        }
        if let Some(t) = self.created_to {
            qb.push(format!(" AND {a}created_at <= ")).push_bind(t);
        }
    }

    /// Ô tìm: SĐT (chứa) hoặc tên (không phân biệt hoa/thường và dấu). Khi SĐT bị che (đường AI) thì chỉ
    /// khớp theo SĐT khi gõ đủ [`MIN_MASKED_PHONE_SEARCH_DIGITS`] chữ số (list che SĐT, tra chứa ngắn là oracle dò số).
    fn push_search(&self, qb: &mut QueryBuilder<Postgres>, search: &str, a: &str) {
        let term = trim_js(search);
        let digits: String = term.chars().filter(char::is_ascii_digit).collect();
        let digits_only = digits.chars().count() >= 6 && digits == term;
        let phone_allowed = self.phone_open || digits.chars().count() >= MIN_MASKED_PHONE_SEARCH_DIGITS;
        if digits_only && phone_allowed {
            qb.push(format!("{a}phone LIKE "))
                .push_bind(format!("%{digits}%"))
                .push(" ESCAPE '\\'");
            return;
        }
        let by_name = |qb: &mut QueryBuilder<Postgres>| {
            qb.push(format!("({a}full_name ILIKE "))
                .push_bind(format!("%{}%", escape_like(term)))
                .push(" ESCAPE '\\'");
            push_folded_ids(qb, term, a);
            qb.push(")");
        };
        if phone_allowed && !digits_only {
            qb.push(format!("({a}phone LIKE "))
                .push_bind(format!("%{}%", escape_like(term)))
                .push(" ESCAPE '\\' OR ");
            by_name(qb);
            qb.push(")");
        } else {
            by_name(qb);
        }
    }
}

/// Thoát `\`, `%`, `_` để chuỗi người dùng gõ khớp theo nghĩa đen trong `LIKE`/`ILIKE ... ESCAPE '\'`.
pub(crate) fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// ` OR id IN (…)`: id khách chưa xoá có tên chứa `term` sau khi bỏ dấu, 5000 khách mới nhất (`foldedIds`). Gập bằng
/// `translate(lower())` của PG thuần, không cần `unaccent`.
pub(crate) fn push_folded_ids(qb: &mut QueryBuilder<Postgres>, term: &str, a: &str) {
    qb.push(format!(
        " OR {a}id IN (SELECT id FROM contacts WHERE deleted_at IS NULL AND translate(lower(full_name), "
    ))
    .push_bind(SQL_FOLD_FROM)
    .push(", ")
    .push_bind(SQL_FOLD_TO)
    .push(") LIKE ")
    .push_bind(fold_contains(term))
    .push(" ESCAPE '\\' ORDER BY id DESC LIMIT 5000)");
}

/// Giải bộ lọc. `phone_open` = SĐT hiện đủ (route HTTP); `false` ⇒ đường AI che SĐT nên tìm theo SĐT đòi đủ chữ số.
/// `team_lead_id`/`dept_head_id` còn trong DTO cho khớp client cũ nhưng không còn tác dụng (không còn cây quản lý).
pub fn resolve(filters: &ContactFilters, phone_open: bool) -> ContactWhere {
    ContactWhere {
        filters: filters.clone(),
        phone_open,
        created_from: filters.created_from.as_deref().and_then(|s| parse_bound(s, false)),
        created_to: filters.created_to.as_deref().and_then(|s| parse_bound(s, true)),
    }
}

/// Mốc `created_from`/`created_to`. `YYYY-MM-DD` là cả ngày đó theo giờ Việt Nam (00:00:00.000 và 23:59:59.999 +07:00);
/// chuỗi ISO có giờ dùng nguyên văn (không múi giờ ⇒ UTC như `new Date` trên máy chủ); không đọc được ⇒ bỏ qua bộ lọc.
fn parse_bound(s: &str, end: bool) -> Option<DateTime<Utc>> {
    if is_date_only(s) {
        let d = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
        let t = if end {
            NaiveTime::from_hms_milli_opt(23, 59, 59, 999)?
        } else {
            NaiveTime::MIN
        };
        return Some(vn_to_utc(d, t));
    }
    parse_js_instant(s)
}

/// Chuỗi ngày giờ ISO 8601 như `new Date(s)`: có múi giờ thì theo múi giờ, không có thì UTC.
pub fn parse_js_instant(s: &str) -> Option<DateTime<Utc>> {
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.with_timezone(&Utc));
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"] {
        if let Ok(n) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(n.and_utc());
        }
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .ok()
        .map(|d| d.and_time(NaiveTime::MIN).and_utc())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn where_of(filters: ContactFilters, phone_open: bool) -> String {
        let w = ContactWhere {
            created_from: filters.created_from.as_deref().and_then(|s| parse_bound(s, false)),
            created_to: filters.created_to.as_deref().and_then(|s| parse_bound(s, true)),
            filters,
            phone_open,
        };
        let mut qb = QueryBuilder::<Postgres>::new("");
        w.push(&mut qb);
        qb.sql().as_str().to_owned()
    }

    #[test]
    fn khong_loc_pham_vi_chu_so_huu() {
        let s = where_of(ContactFilters::default(), true);
        assert_eq!(s, "deleted_at IS NULL");
    }

    #[test]
    fn tim_so_dien_thoai_can_du_chu_so_khi_sdt_bi_che() {
        let f = |q: &str| ContactFilters {
            search: Some(q.into()),
            ..ContactFilters::default()
        };
        // 6 chữ số, SĐT bị che: chỉ tìm theo tên.
        let masked = where_of(f("094601"), false);
        assert!(!masked.contains("phone LIKE"), "{masked}");
        assert!(masked.contains("full_name ILIKE"));
        // Đủ 9 chữ số: tìm theo SĐT.
        assert!(where_of(f("094601234"), false).contains("phone LIKE"));
        // SĐT hiện đủ: 6 chữ số là đủ.
        assert!(where_of(f("094601"), true).contains("phone LIKE"));
        // Từ khoá chữ: hiện đủ thì cả SĐT lẫn tên.
        let both = where_of(f("minh"), true);
        assert!(both.contains("phone LIKE") && both.contains("full_name ILIKE"));
    }

    #[test]
    fn nhan_diem_dan_ngay_theo_gio_viet_nam() {
        // 2026-01-01 00:00 +07:00 = 2025-12-31 17:00 UTC
        let from = parse_bound("2026-01-01", false).unwrap();
        assert_eq!(from.to_rfc3339(), "2025-12-31T17:00:00+00:00");
        let to = parse_bound("2026-01-01", true).unwrap();
        assert_eq!(to.to_rfc3339(), "2026-01-01T16:59:59.999+00:00");
        assert_eq!(
            parse_bound("2026-01-01T10:00:00Z", false).unwrap().to_rfc3339(),
            "2026-01-01T10:00:00+00:00"
        );
        assert!(parse_bound("rác", false).is_none());
    }
}
