//! Vai trò trong tổ chức và gói/tính năng (K12/K25, mô hình Claude Team từ PR C, 29/11/2026).
//!
//! Không còn ma trận quyền: mỗi người có đúng một vai trò trong mỗi tổ chức (`org_members.role` ∈ owner/admin/member, xem
//! [`OrgRole`]); route khai mức vai trò tối thiểu (`trinity_http::router::Access`). Mọi người trong tổ chức thấy toàn bộ dữ
//! liệu của tổ chức; SĐT chỉ bị che khi trả cho AI ([`mask_phone`], tầng MCP). Crate này còn giữ catalog gói/tính năng từ
//! `server/contracts/rbac.json` ([`catalog`]) và bảng tính năng ([`plan`]) và các truy vấn thành viên dùng chung ([`membership`]).

pub mod catalog;
pub mod membership;
pub mod plan;

pub use catalog::{Catalog, catalog};
pub use trinity_auth::OrgRole;

/// Giữ 3 số cuối, che toàn bộ đầu số: `0900000168` ⇒ `***168`. Chuỗi rỗng và `None` giữ nguyên. Dùng cho dữ liệu trả AI và
/// nhật ký (người dùng luôn thấy SĐT đầy đủ).
pub fn mask_phone(phone: Option<&str>) -> Option<String> {
    let p = phone?;
    if p.is_empty() {
        return Some(String::new());
    }
    let digits: String = p.chars().filter(char::is_ascii_digit).collect();
    Some(if digits.len() <= 3 {
        "***".to_owned()
    } else {
        format!("***{}", &digits[digits.len() - 3..])
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn che_so() {
        assert_eq!(super::mask_phone(Some("0900000168")).as_deref(), Some("***168"));
        assert_eq!(super::mask_phone(Some("12")).as_deref(), Some("***"));
        assert_eq!(super::mask_phone(Some("")).as_deref(), Some(""));
        assert_eq!(super::mask_phone(None), None);
    }
}
