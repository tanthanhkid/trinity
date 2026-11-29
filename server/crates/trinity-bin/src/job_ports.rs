//! Cổng cho các job nền đăng ký ở `serve.rs`: cờ tính năng theo từng tổ chức cho job leads, và quyền của chủ endpoint
//! webhook ra (`ActorProvider`).

use sqlx::PgConnection;
use trinity_db::{CompanyRef, TenantDb};
use trinity_integrations::webhooks::actors::{ActorFuture, ActorProvider};
use trinity_integrations::webhooks::payload::ActorScopes;

/// `OrgFeaturesService.isEnabled` cho một công ty, đọc trên chính kết nối job đang giữ (không xin thêm kết nối); đọc lỗi coi
/// là bật (fail-open).
pub struct CompanyFeatures {
    pub company: CompanyRef,
}

impl mod_leads::Features for CompanyFeatures {
    async fn enabled(&self, conn: &mut PgConnection, key: &str) -> bool {
        let ctx = mod_settings::Ctx {
            company_id: Some(self.company.id()),
        };
        match mod_settings::features::get(conn, ctx).await {
            Ok(flags) => flags
                .0
                .iter()
                .find(|(k, _)| *k == key)
                .is_none_or(|(_, on)| on.unwrap_or(true)),
            Err(_) => true,
        }
    }
}

/// Quyền của chủ endpoint webhook ra, tính từ DB (không từ JWT): webhook là cài đặt cấp tổ chức nên chủ phải còn là Admin/Owner
/// đang hoạt động; không thì `None` (không gửi). Payload webhook là dữ liệu cho hệ thống của chính tổ chức: SĐT không che.
pub struct RbacActors;

impl RbacActors {
    async fn load(&self, tenant: &TenantDb, user: i32) -> Result<Option<ActorScopes>, String> {
        let mut conn = tenant.acquire().await.map_err(|e| e.to_string())?;
        let role = trinity_rbac::membership::role_of(&mut conn, user)
            .await
            .map_err(|e| e.to_string())?;
        Ok(role.filter(|r| r.is_admin()).map(|_| ActorScopes {
            mask_phones: false,
            can_manage_custom_objects: true,
        }))
    }
}

impl ActorProvider for RbacActors {
    fn scopes_for<'a>(&'a self, tenant: &'a TenantDb, user_id: i32) -> ActorFuture<'a> {
        Box::pin(self.load(tenant, user_id))
    }
}
