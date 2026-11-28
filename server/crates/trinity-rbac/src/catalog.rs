//! Catalog gói và tính năng từ `server/contracts/rbac.json`, nhúng lúc biên dịch (web import gói TS `@trinity/rbac`; CI kiểm
//! JSON khớp gói TS ở C04). Từ PR C không còn danh mục quyền: vai trò là `owner`/`admin`/`member` (`roles` trong JSON).

use std::collections::HashMap;
use std::sync::LazyLock;

use serde::Deserialize;

/// Công tắc tính năng của tổ chức (`org_features` trong `rbac.json`).
#[derive(Debug, Clone, Deserialize)]
pub struct OrgFeatureDef {
    pub key: String,
    pub label: String,
}

/// Gói (`plans` trong `rbac.json`): chỉ phần Rust cần tới. `max_users = None` ⇒ không giới hạn.
#[derive(Debug, Clone, Deserialize)]
pub struct PlanDef {
    #[serde(rename = "maxUsers")]
    pub max_users: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct Raw {
    plans: HashMap<String, PlanDef>,
    default_plan: String,
    default_signup_plan: String,
    org_features: Vec<OrgFeatureDef>,
    roles: Vec<String>,
}

#[derive(Debug)]
pub struct Catalog {
    org_features: Vec<OrgFeatureDef>,
    /// `["owner", "admin", "member"]`.
    pub roles: Vec<String>,
    plans: HashMap<String, PlanDef>,
    default_plan: String,
    default_signup_plan: String,
}

impl Catalog {
    pub fn org_feature(&self, key: &str) -> Option<&OrgFeatureDef> {
        self.org_features.iter().find(|f| f.key == key)
    }

    pub fn plan(&self, key: &str) -> Option<&PlanDef> {
        self.plans.get(key)
    }

    /// `resolvePlanForCompany`: dòng gói hợp lệ thì theo dòng đó; thiếu hoặc rác: công ty ≥ 2 của chế độ đa công ty = gói đăng
    /// ký mặc định (có giới hạn), còn lại (công ty 1, một công ty) = gói mặc định (`custom`, không giới hạn).
    /// `company = None` là bản một công ty.
    pub fn resolve_plan_for_company(&self, raw: Option<&str>, company: Option<i32>) -> &str {
        if let Some(k) = raw.filter(|k| self.plans.contains_key(*k)) {
            // Trả về khoá nằm trong catalog (không phải `raw`) để thời gian sống gắn với `self`.
            if let Some((key, _)) = self.plans.get_key_value(k) {
                return key;
            }
        }
        if company.is_some_and(|c| c != 1) {
            &self.default_signup_plan
        } else {
            &self.default_plan
        }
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
        plans: raw.plans,
        default_plan: raw.default_plan,
        default_signup_plan: raw.default_signup_plan,
    }
});

pub fn catalog() -> &'static Catalog {
    &CATALOG
}
