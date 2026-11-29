//! Cài đặt thật của [`Ports`]: người nhận (mọi thành viên đang hoạt động), phạm vi (cả tổ chức) và cờ `ai_briefing`
//! của `mod-settings`.
//!
//! Mọi truy vấn chạy trên kết nối bên gọi đưa vào (không xin thêm kết nối từ pool): `run_slot` đang giữ MỘT kết nối khi gọi
//! [`Ports::owners_for`].

use sqlx::PgConnection;
use trinity_db::CompanyRef;

use crate::service::{PERMISSION, Ports, roster_with_permission};
use crate::types::Owners;

/// Khoá cờ tổ chức của bản tin.
pub const FEATURE: &str = "ai_briefing";

/// [`Ports`] của MỘT tổ chức (cờ gói theo tổ chức).
#[derive(Debug, Clone, Copy)]
pub struct RbacPorts {
    pub company: CompanyRef,
}

impl RbacPorts {
    pub fn new(company: CompanyRef) -> Self {
        Self { company }
    }
}

impl Ports for RbacPorts {
    async fn feature_on(&self, conn: &mut PgConnection) -> bool {
        let ctx = mod_settings::Ctx {
            company_id: Some(self.company.id()),
        };
        let feature = FEATURE;
        // Như `OrgFeaturesService.isEnabled`: lỗi đọc coi là bật (fail-open).
        match mod_settings::features::get(conn, ctx).await {
            Ok(flags) => flags
                .0
                .iter()
                .find(|(key, _)| *key == feature)
                .is_none_or(|(_, on)| on.unwrap_or(true)),
            Err(_) => true,
        }
    }

    async fn recipients(&self, conn: &mut PgConnection) -> Vec<i32> {
        match roster_with_permission(conn, PERMISSION).await {
            Ok(ids) => ids,
            Err(e) => {
                tracing::warn!("Đọc danh sách người nhận bản tin lỗi: {e}");
                Vec::new()
            }
        }
    }

    /// Mọi thành viên thấy dữ liệu cả tổ chức (`Owners::All`).
    async fn owners_for(&self, _conn: &mut PgConnection, _user_id: i32, _email: &str) -> Option<Owners> {
        Some(Owners::All)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn khoa_co_dung_ten() {
        assert_eq!(FEATURE, "ai_briefing");
    }
}
