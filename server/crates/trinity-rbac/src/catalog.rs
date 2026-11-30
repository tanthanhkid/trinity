//! Catalog vai trò và tính năng từ `server/contracts/rbac.json`, nhúng lúc biên dịch (web import gói TS `@trinity/rbac`; CI kiểm
//! JSON khớp gói TS ở C04). Từ PR C không còn danh mục quyền: vai trò là `owner`/`admin`/`member` (`roles` trong JSON).

use std::sync::LazyLock;

use serde::Deserialize;

/// Công tắc tính năng của tổ chức (`org_features` trong `rbac.json`).
#[derive(Debug, Clone, Deserialize)]
pub struct OrgFeatureDef {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Deserialize)]
struct Raw {
    org_features: Vec<OrgFeatureDef>,
    roles: Vec<String>,
}

#[derive(Debug)]
pub struct Catalog {
    org_features: Vec<OrgFeatureDef>,
    /// `["owner", "admin", "member"]`.
    pub roles: Vec<String>,
}

impl Catalog {
    pub fn org_feature(&self, key: &str) -> Option<&OrgFeatureDef> {
        self.org_features.iter().find(|f| f.key == key)
    }
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    // Tệp nhúng hỏng là lỗi dựng: panic (test `catalog_nap_duoc` bắt ở bước kiểm cục bộ), không rơi về catalog rỗng
    // (rỗng = mọi quyền bị từ chối hoặc, tệ hơn, admin không có quyền nào được liệt kê).
    #[allow(clippy::expect_used)]
    let raw: Raw = serde_json::from_str(include_str!("../../../contracts/rbac.json")).expect("rbac.json nhúng hỏng");
    assert_eq!(
        raw.roles,
        ["owner", "admin", "member"],
        "rbac.json: roles phải là owner/admin/member"
    );
    Catalog {
        org_features: raw.org_features,
        roles: raw.roles,
    }
});

pub fn catalog() -> &'static Catalog {
    &CATALOG
}
