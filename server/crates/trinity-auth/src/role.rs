//! Vai trò của một người trong một tổ chức (mô hình Claude Team): `org_members.role`.
//!
//! - **Owner** (chủ sở hữu chính, đúng một người mỗi tổ chức): mọi việc của Admin, thêm chuyển quyền chủ và xoá tổ chức.
//! - **Admin**: mời/xoá thành viên, đổi vai trò, cài đặt tổ chức, kết nối kênh cấp tổ chức, xuất toàn bộ dữ liệu.
//! - **Member**: mọi việc trên dữ liệu nghiệp vụ của cả tổ chức (khách, deal, việc, bài, POS, sản phẩm, bản ghi tuỳ biến,
//!   hộp thư, đăng bài, báo cáo, nối AI của chính mình).
//!
//! Danh sách route theo vai trò: `docs/thanh-vien.md`.

use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum OrgRole {
    Member,
    Admin,
    Owner,
}

impl OrgRole {
    /// Giá trị cột `org_members.role`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Member => "member",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "owner" => Some(Self::Owner),
            "admin" => Some(Self::Admin),
            "member" => Some(Self::Member),
            _ => None,
        }
    }

    /// Admin hoặc Owner: được chỉnh cài đặt quan trọng của tổ chức.
    pub const fn is_admin(self) -> bool {
        matches!(self, Self::Admin | Self::Owner)
    }

    pub const fn is_owner(self) -> bool {
        matches!(self, Self::Owner)
    }

    /// Tên hiển thị tiếng Việt.
    pub const fn label(self) -> &'static str {
        match self {
            Self::Owner => "Chủ sở hữu",
            Self::Admin => "Quản trị",
            Self::Member => "Thành viên",
        }
    }

    /// Vai trò này có đạt mức `min` không (Owner ≥ Admin ≥ Member).
    pub fn at_least(self, min: OrgRole) -> bool {
        self >= min
    }
}

impl fmt::Display for OrgRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thu_tu_va_chuoi() {
        assert!(OrgRole::Owner.at_least(OrgRole::Admin));
        assert!(OrgRole::Admin.at_least(OrgRole::Member));
        assert!(!OrgRole::Member.at_least(OrgRole::Admin));
        assert!(!OrgRole::Admin.at_least(OrgRole::Owner));
        for r in [OrgRole::Owner, OrgRole::Admin, OrgRole::Member] {
            assert_eq!(OrgRole::parse(r.as_str()), Some(r));
        }
        assert_eq!(OrgRole::parse("Quản trị"), None);
        assert!(OrgRole::Owner.is_admin() && OrgRole::Admin.is_admin() && !OrgRole::Member.is_admin());
    }
}
