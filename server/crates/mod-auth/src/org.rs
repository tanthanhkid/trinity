//! Tổ chức của tôi (mô hình Claude Team, PR C; docs/thanh-vien.md): liệt kê, tạo, chuyển tổ chức (cấp token mới), sửa tên/logo
//! (Admin), xoá tổ chức (Owner). Thành viên và lời mời: `mod-users::members` và [`crate::invitations`].

#![allow(clippy::result_large_err)]

use serde_json::{Value, json};
use trinity_auth::OrgRole;
use trinity_db::CompanyRef;
use trinity_db::provision::{ProvisionError, create_org};
use trinity_kernel::error::HttpError;

use crate::{AuthFail, AuthService, Res, internal};

/// Độ dài tối đa tên tổ chức.
pub const ORG_NAME_MAX: usize = 200;
/// Số tổ chức tối đa một người làm chủ (chống tạo tràn lan).
pub const MAX_OWNED_ORGS: usize = 20;

fn clean_name(raw: &str) -> Result<String, HttpError> {
    let name = raw.trim();
    if name.chars().count() < 2 {
        return Err(HttpError::bad_request("Tên tổ chức tối thiểu 2 ký tự"));
    }
    if name.chars().count() > ORG_NAME_MAX {
        return Err(HttpError::bad_request(format!(
            "Tên tổ chức tối đa {ORG_NAME_MAX} ký tự"
        )));
    }
    Ok(name.to_owned())
}

/// Gói THỰC TẾ của tổ chức (ghi đè theo công ty hoặc gói của chủ sở hữu, docs/chinh-sach-goi.md §1, §3) kèm hạn mức và mức dùng.
/// `null` ở hạn mức = không giới hạn. Công tắc `PLAN_LIMITS_ENABLED` tắt (bản tự cài): không giới hạn gì, web ẩn thẻ gói.
async fn service_plan_json(c: &mut sqlx::PgConnection) -> Res<Value> {
    use trinity_db::plans;
    let op = plans::org_plan(c).await.map_err(|e| internal("gói dịch vụ", e))?;
    let enabled = plans::limits_enabled();
    let tier = op.for_limits();
    let limits = tier.limits();
    // Chỉ đếm khi có trần khách: tắt giới hạn hoặc gói không giới hạn ⇒ `usage.contacts = null` (khỏi quét bảng khách); còn lại đếm
    // dừng ở trần + 1 nên công ty hàng nghìn khách vẫn nhanh (mức dùng hiển thị tối đa trần + 1).
    let contacts = match limits.contacts_per_company {
        Some(cap) if enabled => Some(
            plans::count_contacts_capped(c, cap + 1)
                .await
                .map_err(|e| internal("đếm khách hàng", e))?,
        ),
        _ => None,
    };
    // Người dùng x/y: người đang hoạt động + lời mời đang chờ (đúng cách `assert_user_slot_available` đếm).
    let users = match limits.users_per_company {
        Some(_) if enabled => {
            let active = trinity_rbac::membership::active_count(c)
                .await
                .map_err(|e| internal("đếm thành viên", e))?;
            let pending: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT count(*)::bigint FROM org_invitations i WHERE {}",
                crate::invitations::USABLE_INVITATION_SQL
            )))
            .fetch_one(&mut *c)
            .await
            .map_err(|e| internal("đếm lời mời", e))?;
            Some(active + pending)
        }
        _ => None,
    };
    let missing: Vec<Value> = trinity_rbac::plan::PLAN_GATED_FEATURES
        .iter()
        .filter(|k| !tier.plan.has_feature(k))
        .map(|k| json!({ "key": k, "label": trinity_rbac::plan::feature_label(k).unwrap_or(k) }))
        .collect();
    let expires_at = if enabled { op.expires_at() } else { None };
    Ok(json!({
        "limits_enabled": enabled,
        "plan": tier.as_str(),
        "label": tier.label(),
        "source": op.source.as_str(),
        "owner_email": op.owner_email,
        "owner_plan": op.owner.plan.as_str(),
        "expires_at": expires_at,
        "expired": enabled && op.lapsed() && op.owner.expired,
        "limits": {
            "companies": limits.companies,
            "contacts_per_company": limits.contacts_per_company,
            "users_per_company": limits.users_per_company,
        },
        "usage": { "contacts": contacts, "users": users },
        "missing_features": if enabled { missing } else { Vec::new() },
    }))
}

/// Thay đổi của `PATCH /org`.
#[derive(Debug, Clone, Default)]
pub struct OrgPatch {
    pub name: Option<String>,
    /// `Some(None)` = xoá logo.
    pub logo_url: Option<Option<String>>,
}

impl AuthService {
    /// `GET /org` (mọi thành viên): tổ chức hiện tại kèm vai trò của tôi và số thành viên.
    pub async fn current_org(&self, company: CompanyRef, role: OrgRole) -> Res<Value> {
        let mut c = self.conn(company).await?;
        let row: Option<(String, Option<String>)> =
            sqlx::query_as("SELECT name, logo_url FROM orgs WHERE id = trinity_org_id()")
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| internal("tổ chức", e))?;
        let (name, logo_url) = row.ok_or_else(|| HttpError::not_found("Không tìm thấy tổ chức"))?;
        let members = trinity_rbac::membership::active_count(&mut c)
            .await
            .map_err(|e| internal("đếm thành viên", e))?;
        let owner = trinity_rbac::membership::owner_id(&mut c)
            .await
            .map_err(|e| internal("chủ sở hữu", e))?;
        let service_plan = service_plan_json(&mut c).await?;
        Ok(json!({
            "id": company.id(),
            "name": name,
            "logo_url": logo_url,
            "plan": service_plan["plan"].clone(),
            "service_plan": service_plan,
            "member_count": members,
            "owner_user_id": owner,
            "role": role.as_str(),
            "role_name": role.label(),
            "is_admin": role.is_admin(),
            "is_owner": role.is_owner(),
        }))
    }

    /// `GET /orgs`: các tổ chức tôi đang là thành viên, kèm vai trò; `current` = tổ chức của token.
    pub async fn my_orgs(&self, company: CompanyRef, user_id: i32) -> Res<Value> {
        let orgs = self.orgs_of(user_id).await?;
        Ok(json!({ "data": orgs, "current_org_id": company.id() }))
    }

    /// `POST /orgs`: tạo tổ chức mới, tôi là chủ sở hữu, rồi vào luôn tổ chức đó (phản hồi như đăng nhập: token mới).
    pub async fn create_my_org(&self, user_id: i32, name: &str, ip: Option<&str>) -> Res<Value> {
        let name = clean_name(name)?;
        let owned = self
            .platform
            .memberships(user_id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?
            .iter()
            .filter(|m| m.role == "owner")
            .count();
        if owned >= MAX_OWNED_ORGS {
            return Err(HttpError::conflict(format!("Mỗi người làm chủ tối đa {MAX_OWNED_ORGS} tổ chức")).into());
        }
        let org = create_org(&self.db, &self.platform, user_id, &name)
            .await
            .map_err(|e| match e {
                ProvisionError::PlanLimit(limit) => AuthFail::from(limit.http()),
                other => internal("tạo tổ chức", other),
            })?;
        let user = self
            .find_by_id(org, user_id)
            .await?
            .ok_or_else(|| HttpError::nest(500, Some("Chưa tạo được tổ chức, vui lòng thử lại".into())))?;
        self.complete_login(org, user, ip, "create_org").await
    }

    /// `POST /orgs/:id/switch`: cấp token mới cho tổ chức `org_id`; phải đang là thành viên hoạt động của tổ chức đó (không thì
    /// 404 như tổ chức không tồn tại: không lộ tổ chức của người khác).
    pub async fn switch_org(&self, user_id: i32, org_id: i64, ip: Option<&str>) -> Res<Value> {
        let memberships = self
            .platform
            .memberships(user_id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?;
        let Some(m) = memberships.into_iter().find(|m| i64::from(m.org.id()) == org_id) else {
            return Err(HttpError::not_found("Không tìm thấy tổ chức").into());
        };
        let user = self
            .find_by_id(m.org, user_id)
            .await?
            .ok_or_else(|| HttpError::not_found("Không tìm thấy tổ chức"))?;
        self.complete_login(m.org, user, ip, "switch_org").await
    }

    /// `PATCH /org` (Admin): tên, logo. Ghi `orgs` (kết nối platform: bảng `orgs` chỉ platform được ghi) và cài đặt
    /// `company_name`/`logo_url` của tổ chức (nơi web và thư đang đọc).
    pub async fn update_org(&self, company: CompanyRef, actor: i32, patch: &OrgPatch) -> Res<Value> {
        let name = patch.name.as_deref().map(clean_name).transpose()?;
        if let Some(Some(url)) = &patch.logo_url
            && url.len() > 2048
        {
            return Err(HttpError::bad_request("logo_url quá dài").into());
        }
        let before = self.current_org(company, OrgRole::Admin).await?;
        {
            let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
            if let Some(n) = &name {
                sqlx::query("UPDATE orgs SET name = $2, updated_at = now() WHERE id = $1")
                    .bind(i64::from(company.id()))
                    .bind(n)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| internal("đổi tên tổ chức", e))?;
            }
            if let Some(logo) = &patch.logo_url {
                sqlx::query("UPDATE orgs SET logo_url = $2, updated_at = now() WHERE id = $1")
                    .bind(i64::from(company.id()))
                    .bind(logo.as_deref().map(str::trim).filter(|s| !s.is_empty()))
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| internal("logo tổ chức", e))?;
            }
            tx.commit().await.map_err(|e| internal("commit", e))?;
        }
        let mut tx = self.tenant_tx(company).await?;
        let mut settings: Vec<(&str, String)> = Vec::new();
        if let Some(n) = &name {
            settings.push(("company_name", n.clone()));
        }
        if let Some(logo) = &patch.logo_url {
            settings.push(("logo_url", logo.clone().unwrap_or_default()));
        }
        for (key, value) in settings {
            sqlx::query(
                "INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())
                 ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
            )
            .bind(key)
            .bind(value)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("cài đặt tổ chức", e))?;
        }
        sqlx::query(
            "INSERT INTO rbac_audit_log (actor_id, action, target_type, target_id, before, after)
             VALUES ($1, 'org.update', 'org', $2, $3, $4)",
        )
        .bind(actor)
        .bind(company.id())
        .bind(&before)
        .bind(json!({ "name": name, "logo_url": patch.logo_url }))
        .execute(&mut *tx)
        .await
        .map_err(|e| internal("nhật ký", e))?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        self.platform.forget_company(Some(company.id()));
        self.current_org(company, OrgRole::Admin).await
    }

    /// `DELETE /org` (Owner): xoá mềm tổ chức (`status = 'deleted'`): mọi token của tổ chức hết dùng được ngay, job nền bỏ qua,
    /// dữ liệu giữ nguyên (khôi phục bằng tay trong DB nếu cần). Phải gõ đúng tên tổ chức để xác nhận.
    pub async fn delete_org(&self, company: CompanyRef, actor: i32, confirm_name: &str) -> Res<Value> {
        let current = self.current_org(company, OrgRole::Owner).await?;
        let name = current["name"].as_str().unwrap_or_default();
        if confirm_name.trim() != name.trim() {
            return Err(HttpError::bad_request("Gõ đúng tên tổ chức để xác nhận xoá").into());
        }
        {
            let mut tx = self.tenant_tx(company).await?;
            sqlx::query(
                "INSERT INTO rbac_audit_log (actor_id, action, target_type, target_id, before, after)
                 VALUES ($1, 'org.delete', 'org', $2, $3, NULL)",
            )
            .bind(actor)
            .bind(company.id())
            .bind(&current)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("nhật ký", e))?;
            tx.commit().await.map_err(|e| internal("commit", e))?;
        }
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        sqlx::query("UPDATE orgs SET status = 'deleted', deleted_at = now(), updated_at = now() WHERE id = $1")
            .bind(i64::from(company.id()))
            .execute(&mut *c)
            .await
            .map_err(|e| internal("xoá tổ chức", e))?;
        drop(c);
        self.platform.forget_company(Some(company.id()));
        let remaining = self.orgs_of(actor).await?;
        Ok(json!({ "message": "Đã xoá tổ chức", "orgs": remaining }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ten_to_chuc() {
        assert!(clean_name(" A ").is_err());
        assert_eq!(clean_name("  Cửa hàng An ").unwrap(), "Cửa hàng An");
        assert!(clean_name(&"x".repeat(201)).is_err());
    }
}
