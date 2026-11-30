//! Tính năng của tổ chức, gói dịch vụ, cổng tính năng (`@RequireOrgFeature`) và hạn mức người dùng (`maxUsers`) —
//! bản Rust của `packages/rbac/src/org-features.ts`, `services/crm/src/usage/org-feature.guard.ts` và
//! `packages/rbac-nest/src/plan-limits.ts` (K25). Hàm thuần: đọc `settings` (`org_features`, `org_plan`) và đếm
//! người nằm ở tầng gọi. Bảng khoá, nhãn, gói nhúng ở đây được kiểm với bản TS bằng bảng ca dùng chung
//! `server/contracts/cases/plan.json` (test `tests/plan_cases.rs`), nên lệch nhãn là test đỏ. Bảng gói (hạn mức, tính năng gắn
//! gói, hạn mức kênh) KHÔNG nằm ở đây mà ở MỘT chỗ: `trinity_db::plans::Plan::limits` (docs/chinh-sach-goi.md §2).

use std::collections::BTreeMap;

use serde_json::Value;
pub use trinity_db::plans::ChannelLimits;
use trinity_db::plans::{FREE_LOCKED_FEATURES, Tier};

/// `(khoá, nhãn, nhóm)` theo thứ tự của `ORG_FEATURES`.
pub const ORG_FEATURES: [(&str, &str, &str); 16] = [
    ("dashboard", "Tổng quan", "core"),
    ("contacts", "Khách hàng", "core"),
    ("kanban", "Công việc", "core"),
    ("reports", "Báo cáo", "core"),
    ("inbox", "Hộp thư", "channels"),
    ("facebook_page", "Fanpage Facebook", "channels"),
    ("zalo_oa", "Zalo OA", "channels"),
    ("social_posting", "Đăng đa kênh", "channels"),
    ("products", "Sản phẩm", "sales"),
    ("pos", "Bán hàng (POS)", "sales"),
    ("online_store", "Trang bán hàng", "sales"),
    ("newsfeed", "Bảng tin", "people"),
    ("integrations", "Kết nối & AI", "advanced"),
    ("ai_briefing", "Bản tin sáng/chiều", "advanced"),
    ("lead_scoring", "Chấm điểm khách tiềm năng", "advanced"),
    ("stale_reminders", "Nhắc việc treo", "advanced"),
];

/// Khoá mới cần bật tay: khoá vắng = TẮT (`DEFAULT_OFF_FEATURES`).
pub const DEFAULT_OFF_FEATURES: [&str; 1] = ["online_store"];

/// Cờ do gói quyết định: gói Free không có (`trinity_db::plans::FREE_LOCKED_FEATURES`).
pub const PLAN_GATED_FEATURES: [&str; 4] = FREE_LOCKED_FEATURES;

/// Khoá công tắc của tính năng đã gỡ: nhận rồi bỏ qua.
pub const RETIRED_ORG_FEATURE_KEYS: [&str; 6] = [
    "google_sheets",
    "commerce_connectors",
    "payments",
    "management",
    "attendance",
    "payroll",
];

pub fn is_org_feature_key(k: &str) -> bool {
    ORG_FEATURES.iter().any(|(key, _, _)| *key == k)
}

pub fn feature_label(k: &str) -> Option<&'static str> {
    ORG_FEATURES.iter().find(|(key, _, _)| *key == k).map(|(_, l, _)| *l)
}

/// Khoá tính năng đã kiểm có trong danh mục [`ORG_FEATURES`]: nơi gọi [`require_org_feature`] không thể truyền khoá gõ sai
/// (lỗi lộ ra ở chỗ dựng khoá, không bị cổng lặng lẽ cho qua).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OrgFeatureKey(&'static str);

impl OrgFeatureKey {
    /// `None` nếu khoá không có trong danh mục.
    pub fn parse(k: &str) -> Option<Self> {
        ORG_FEATURES
            .iter()
            .find(|(key, _, _)| *key == k)
            .map(|(key, _, _)| Self(key))
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }
}

/// Đủ khoá, mỗi khoá một boolean.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrgFeatures(BTreeMap<&'static str, bool>);

impl OrgFeatures {
    pub fn get(&self, key: &str) -> Option<bool> {
        self.0.get(key).copied()
    }

    /// Đặt một khoá có trong danh mục (khoá lạ bị bỏ qua): dùng khi `PUT /settings/org-features` cập nhật một phần.
    pub fn set(&mut self, key: &str, value: bool) {
        if let Some((k, _, _)) = ORG_FEATURES.iter().find(|(k, _, _)| *k == key) {
            self.0.insert(k, value);
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&'static str, bool)> + '_ {
        ORG_FEATURES.iter().map(|(k, _, _)| (*k, self.0[k]))
    }

    /// `{khoá: bool}` theo thứ tự `ORG_FEATURES`.
    pub fn to_json(&self) -> Value {
        Value::Object(self.iter().map(|(k, v)| (k.to_owned(), Value::Bool(v))).collect())
    }
}

/// `BLANK_SYSTEM_FEATURES`: hệ thống chưa dựng quy trình, chỉ giữ `integrations`.
pub fn blank_system_features() -> OrgFeatures {
    OrgFeatures(
        ORG_FEATURES
            .iter()
            .map(|(k, _, _)| (*k, *k == "integrations"))
            .collect(),
    )
}

/// `resolveOrgFeatures`: cấu hình thô (JSON đã lưu, có thể thiếu khoá/rác) → đủ khoá. Khoá thiếu hoặc không phải
/// boolean lấy theo `defaults`, rồi theo [`DEFAULT_OFF_FEATURES`] (không có = BẬT, fail-open).
pub fn resolve_org_features(raw: &Value, defaults: Option<&OrgFeatures>) -> OrgFeatures {
    OrgFeatures(
        ORG_FEATURES
            .iter()
            .map(|(k, _, _)| {
                let v = match raw.get(*k) {
                    Some(Value::Bool(b)) => *b,
                    _ => defaults
                        .and_then(|d| d.get(k))
                        .unwrap_or(!DEFAULT_OFF_FEATURES.contains(k)),
                };
                (*k, v)
            })
            .collect(),
    )
}

/// `applyPlanToFeatures`: cờ hiệu lực = (gói có cờ đó) VÀ (không bị admin tắt tay). Gói chỉ hạ cờ theo gói; cấu hình đã lưu giữ nguyên.
pub fn apply_plan_to_features(features: &OrgFeatures, tier: Tier) -> OrgFeatures {
    let mut out = features.clone();
    for k in PLAN_GATED_FEATURES {
        if !tier.plan.has_feature(k) {
            out.0.insert(k, false);
        }
    }
    out
}

/// 403 của cổng tính năng.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("Tính năng \"{label}\" chưa bật hoặc không có trong gói hiện tại.")]
pub struct FeatureDisabled {
    pub key: &'static str,
    pub label: &'static str,
}

/// `@RequireOrgFeature(key)`: `features` đã tính gói ([`apply_plan_to_features`]). Tắt ⇒ [`FeatureDisabled`] (HTTP 403,
/// câu tiếng Việt). Khoá có kiểu [`OrgFeatureKey`] nên luôn nằm trong danh mục; khoá thiếu trong `features` thì cho qua
/// (guard TS chỉ chặn khi `=== false`).
pub fn require_org_feature(features: &OrgFeatures, key: OrgFeatureKey) -> Result<(), FeatureDisabled> {
    if features.get(key.0) != Some(false) {
        return Ok(());
    }
    let label = feature_label(key.0).unwrap_or(key.0);
    Err(FeatureDisabled { key: key.0, label })
}

/// Câu báo khi hết chỗ; dùng chung cho tạo người dùng, mở khoá, tạo/nhận lời mời.
pub fn user_limit_message(max: i64) -> String {
    format!("Gói hiện tại tối đa {max} người, liên hệ để nâng gói.")
}

/// 409 khi đạt hạn mức người dùng.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}", user_limit_message(*max))]
pub struct UserLimitReached {
    pub max: i64,
}

/// Phần quyết định của việc kiểm chỗ: còn chỗ khi `đang hoạt động + lời mời đang chờ < max` (`None` = không giới hạn). Tầng gọi
/// đếm trong cùng giao dịch, sau khi lấy khoá advisory ([`USER_SLOT_LOCK`]), và trước khi ghi người mới. `max` lấy từ
/// `trinity_db::plans::OrgPlan::max_users`.
pub fn check_user_slot(max: Option<i64>, active: i64, pending: i64) -> Result<(), UserLimitReached> {
    match max {
        Some(max) if active + pending >= max => Err(UserLimitReached { max }),
        _ => Ok(()),
    }
}

/// Khoá advisory tuần tự hoá "đếm chỗ rồi thêm người" (cùng số với `USER_SLOT_LOCK` của bản TS; khoá đôi với id công ty).
pub const USER_SLOT_LOCK: i32 = 726_354_004;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn goi_free_tat_tinh_nang_gan_goi_nhung_giu_cau_hinh() {
        let all = resolve_org_features(&serde_json::json!({"ai_briefing": true, "online_store": true}), None);
        let free = apply_plan_to_features(&all, Tier::FREE);
        for k in PLAN_GATED_FEATURES {
            assert_eq!(free.get(k), Some(false), "{k}");
        }
        assert_eq!(free.get("zalo_oa"), Some(true));
        assert_eq!(free.get("facebook_page"), Some(true));
        assert_eq!(apply_plan_to_features(&all, Tier::ENTERPRISE), all);
    }

    #[test]
    fn kiem_cho_nguoi() {
        assert!(check_user_slot(None, 999, 999).is_ok());
        assert!(check_user_slot(Some(3), 2, 0).is_ok());
        assert_eq!(check_user_slot(Some(3), 2, 1), Err(UserLimitReached { max: 3 }));
        assert_eq!(
            check_user_slot(Some(3), 3, 0).unwrap_err().to_string(),
            "Gói hiện tại tối đa 3 người, liên hệ để nâng gói."
        );
    }

    #[test]
    fn khoa_tinh_nang_co_kieu() {
        assert!(OrgFeatureKey::parse("khong_co").is_none());
        let k = OrgFeatureKey::parse("pos").unwrap();
        assert_eq!(k.as_str(), "pos");
        let mut f = resolve_org_features(&Value::Null, None);
        assert!(require_org_feature(&f, k).is_ok());
        f.set("pos", false);
        assert_eq!(
            require_org_feature(&f, k),
            Err(FeatureDisabled {
                key: "pos",
                label: "Bán hàng (POS)"
            })
        );
    }
}
