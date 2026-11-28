//! Luật bảo vệ dùng chung của quản lý thành viên (mô hình Claude Team): Chủ sở hữu không bị ai khoá/xoá/hạ vai trò, hạn mức
//! người dùng của gói, lời mời đang chờ. Mọi hàm nhận `&mut PgConnection` đã gắn tổ chức (`TenantConn`/`TenantTx` deref ra kiểu
//! này); hàm cần khoá advisory phải chạy TRONG giao dịch.

// AppError/HttpError của kernel là kiểu lỗi chung của handler; giữ nguyên, không bọc Box.
#![allow(clippy::result_large_err)]

use std::sync::LazyLock;

use serde::Deserialize;
use sqlx::PgConnection;
use trinity_auth::OrgRole;
use trinity_db::CompanyRef;
use trinity_db::pg_error::app_error;
use trinity_kernel::error::{AppError, HttpError};

pub type R<T> = Result<T, AppError>;

pub fn db(e: sqlx::Error) -> AppError {
    app_error(&e)
}

/// Khoá advisory tuần tự hoá mọi thao tác có thể làm hết Quản trị.
pub const ADMIN_MUTATION_LOCK: i64 = 724_001;
/// Khoá advisory của việc "đếm chỗ trống rồi thêm người" (khoá đôi: loại khoá + id công ty).
pub const USER_SLOT_LOCK: i32 = 726_354_004;

pub async fn lock_admin_mutation(conn: &mut PgConnection) -> R<()> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(ADMIN_MUTATION_LOCK)
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    Ok(())
}

pub async fn lock_user_slots(conn: &mut PgConnection, company: CompanyRef) -> R<()> {
    sqlx::query("SELECT pg_advisory_xact_lock($1, $2)")
        .bind(USER_SLOT_LOCK)
        .bind(company.id())
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    Ok(())
}

/// Người thực hiện (đã xác thực, có vai trò trong tổ chức).
#[derive(Debug, Clone)]
pub struct Actor {
    pub user_id: i32,
    pub company: CompanyRef,
    pub role: OrgRole,
}

impl Actor {
    pub fn is_admin(&self) -> bool {
        self.role.is_admin()
    }
}

/// Tư cách thành viên của `user` trong tổ chức của kết nối: `(role, status, removed)`; không có ⇒ 404.
pub async fn membership(conn: &mut PgConnection, user: i32) -> R<(OrgRole, String, bool)> {
    let row: Option<(String, String, bool)> = sqlx::query_as(
        "SELECT role, status, removed_at IS NOT NULL FROM org_members WHERE org_id = trinity_org_id() AND user_id = $1",
    )
    .bind(user)
    .fetch_optional(&mut *conn)
    .await
    .map_err(db)?;
    let (role, status, removed) = row.ok_or_else(|| HttpError::not_found("Không tìm thấy người dùng"))?;
    Ok((OrgRole::parse(&role).unwrap_or(OrgRole::Member), status, removed))
}

/// Người thực hiện quản lý được `target`: phải là Admin/Owner (router đã chặn), không tự thao tác lên mình, không đụng Chủ sở
/// hữu (phải chuyển quyền chủ trước). Trả vai trò hiện tại của người bị thao tác.
pub async fn assert_can_manage_user(conn: &mut PgConnection, actor: &Actor, target: i32, what: &str) -> R<OrgRole> {
    if !actor.is_admin() {
        return Err(HttpError::forbidden("Chỉ Quản trị hoặc Chủ sở hữu mới làm được việc này").into());
    }
    if actor.user_id == target {
        return Err(HttpError::forbidden(format!("Không thể tự {what} chính mình")).into());
    }
    let (role, _, removed) = membership(conn, target).await?;
    if removed {
        return Err(HttpError::not_found("Không tìm thấy người dùng").into());
    }
    if role.is_owner() {
        return Err(HttpError::forbidden(format!("Không thể {what} Chủ sở hữu. Hãy chuyển quyền chủ trước.")).into());
    }
    Ok(role)
}

/// Tài khoản `target` chỉ thuộc tổ chức này (không là thành viên tổ chức nào khác)? Việc đụng tới TÀI KHOẢN (email, mật khẩu)
/// chỉ được làm khi đúng vậy: quản trị tổ chức A không được đổi mật khẩu của người còn ở tổ chức B.
pub async fn assert_account_only_here(pdb: &trinity_db::Db, company: CompanyRef, target: i32) -> R<()> {
    // Kết nối platform: tư cách thành viên ở tổ chức khác không hiện trên kết nối của tổ chức này (RLS).
    let mut c = pdb.platform().acquire().await.map_err(AppError::internal)?;
    let elsewhere: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM org_members m JOIN orgs o ON o.id = m.org_id
                         WHERE m.user_id = $1 AND m.org_id <> $2 AND m.removed_at IS NULL AND o.status <> 'deleted')",
    )
    .bind(target)
    .bind(i64::from(company.id()))
    .fetch_one(&mut *c)
    .await
    .map_err(db)?;
    if elsewhere {
        return Err(HttpError::conflict(
            "Người này còn là thành viên tổ chức khác: chỉ chính họ đổi được email/mật khẩu của tài khoản",
        )
        .into());
    }
    Ok(())
}

#[derive(Deserialize)]
struct PlanRow {
    #[serde(rename = "maxUsers")]
    max_users: Option<i64>,
}

#[derive(Deserialize)]
struct PlansFile {
    plans: std::collections::BTreeMap<String, PlanRow>,
    default_plan: String,
    default_signup_plan: String,
}

static PLANS: LazyLock<PlansFile> = LazyLock::new(|| {
    #[allow(clippy::expect_used)]
    serde_json::from_str(include_str!("../../../contracts/rbac.json")).expect("rbac.json nhúng hỏng")
});

/// Giới hạn người dùng của gói đang áp: dòng `org_plan` hợp lệ thì theo dòng đó; thiếu thì công ty khác 1 của chế độ
/// nhiều công ty dùng gói đăng ký mặc định, còn lại gói mặc định. `None` = không giới hạn.
pub fn max_users(raw: Option<&str>, company: CompanyRef) -> Option<i64> {
    let key = match raw.map(str::trim).filter(|k| PLANS.plans.contains_key(*k)) {
        Some(k) => k.to_owned(),
        None if company.id() != 1 => PLANS.default_signup_plan.clone(),
        None => PLANS.default_plan.clone(),
    };
    PLANS.plans.get(&key).and_then(|p| p.max_users)
}

/// Lời mời "nhận được thật" (còn hạn, chưa dùng/huỷ, người mời còn là Admin/Owner đang hoạt động). Cùng câu với
/// `mod_auth::USABLE_INVITATION_SQL`.
const USABLE_INVITATION_SQL: &str = "i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  AND EXISTS (
    SELECT 1 FROM org_members m JOIN users u ON u.id = m.user_id
     WHERE m.org_id = i.org_id AND m.user_id = i.invited_by AND m.role IN ('owner', 'admin')
       AND m.removed_at IS NULL AND m.status = 'active' AND u.status = 'active' AND u.deleted_at IS NULL)";

/// Chặn thêm/kích hoạt người khi `người active + lời mời đang chờ` đã đạt `maxUsers` của gói. PHẢI chạy trong giao dịch và
/// TRƯỚC khi ghi người mới (lấy khoá advisory của công ty đến hết giao dịch).
pub async fn assert_user_slot_available(conn: &mut PgConnection, company: CompanyRef) -> R<()> {
    let plan: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'org_plan'")
        .fetch_optional(&mut *conn)
        .await
        .map_err(db)?;
    let Some(max) = max_users(plan.as_deref(), company) else {
        return Ok(());
    };
    lock_user_slots(conn, company).await?;
    let active = trinity_rbac::membership::active_count(conn).await.map_err(db)?;
    let pending: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT count(*) FROM org_invitations i WHERE {USABLE_INVITATION_SQL}"
    )))
    .fetch_one(&mut *conn)
    .await
    .map_err(db)?;
    if active + pending >= max {
        return Err(HttpError::conflict(format!("Gói hiện tại tối đa {max} người, liên hệ để nâng gói.")).into());
    }
    Ok(())
}

/// Thêm người trực tiếp cho email đang có lời mời chờ: huỷ lời mời TRONG giao dịch và TRƯỚC khi kiểm chỗ.
pub async fn revoke_pending_for_email(conn: &mut PgConnection, company: CompanyRef, email: &str) -> R<()> {
    lock_user_slots(conn, company).await?;
    sqlx::query(
        "UPDATE org_invitations SET revoked_at = now()
          WHERE lower(email) = lower($1) AND accepted_at IS NULL AND revoked_at IS NULL",
    )
    .bind(email.trim())
    .execute(&mut *conn)
    .await
    .map_err(db)?;
    Ok(())
}

/// Người mời bị khoá/xoá: các lời mời còn chờ của họ chết cùng.
pub async fn revoke_pending_by(conn: &mut PgConnection, company: CompanyRef, user: i32) -> R<()> {
    lock_user_slots(conn, company).await?;
    sqlx::query("UPDATE org_invitations SET revoked_at = now() WHERE invited_by = $1 AND accepted_at IS NULL AND revoked_at IS NULL")
        .bind(user)
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gioi_han_nguoi_dung_theo_goi() {
        let c1 = CompanyRef::DEFAULT;
        let c2 = CompanyRef::new(2).unwrap();
        // Tổ chức 1 không có dòng: gói `custom` ⇒ không giới hạn; tổ chức 2 thiếu dòng ⇒ gói đăng ký mặc định (10 người).
        assert_eq!(max_users(None, c1), None);
        assert_eq!(max_users(Some("rác"), c1), None);
        assert_eq!(max_users(None, c2), Some(10));
        assert_eq!(max_users(Some(" ket_noi "), c1), Some(10));
    }
}
