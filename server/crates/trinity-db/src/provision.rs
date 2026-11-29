//! Tạo tổ chức mới khi đăng ký (`SIGNUP_ENABLED`): một giao dịch trên bảng chung tạo dòng `orgs`, người dùng chủ, tư cách
//! thành viên `owner` và dữ liệu đầu (tuỳ chọn mặc định, bảng việc mặc định, `company_name`, `org_plan`). Người đã có tài
//! khoản tạo thêm tổ chức qua [`create_org`] (`POST /orgs`). Không còn tạo schema: lỗi giữa chừng thì giao dịch huỷ hết, không có gì để dọn.
//!
//! Hai đăng ký cùng email đồng thời nối tiếp nhau trên khoá advisory ([`SIGNUP_LOCK`] + `hashtext(email)`): bên sau thấy
//! người dùng của bên trước và nhận [`ProvisionError::EmailTaken`].

use sqlx::PgConnection;

use crate::plans::{self, PlanLimit};
use crate::platform::{Platform, SIGNUP_LOCK};
use crate::{Db, DbError, OrgRef};

/// Gói mặc định của đăng ký mới (`DEFAULT_SIGNUP_PLAN` của `@trinity/rbac`).
pub const DEFAULT_SIGNUP_PLAN: &str = "mac_dinh";

/// Khoảng cách vị trí cột bảng việc (`POSITION_GAP` của `kanban-default.seed.ts`).
const KANBAN_POSITION_GAP: f64 = 1024.0;

/// (group_key, value, label, sort_order, is_system) của `ALL_SETTING_OPTIONS` (`setting-options.seed.ts`).
const SETTING_OPTIONS: &[(&str, &str, &str, i32, bool)] = &[
    ("contact_source", "website", "Website", 1, true),
    ("contact_source", "facebook", "Facebook", 2, true),
    ("contact_source", "zalo", "Zalo", 3, true),
    ("contact_source", "referral", "Giới thiệu", 4, true),
    ("contact_source", "partner_referral", "Đối tác giới thiệu", 5, true),
    ("contact_source", "ads", "Quảng cáo", 6, true),
    ("contact_source", "other", "Khác", 7, true),
    ("contact_stage", "new", "Mới", 1, true),
    ("contact_stage", "follow_up_1", "Đang tư vấn", 2, true),
    ("contact_stage", "follow_up_2", "Đã báo giá", 3, true),
    ("contact_stage", "follow_up_3", "Sắp chốt", 4, true),
    ("contact_detail_status", "follow_up_later", "Hẹn liên hệ lại", 1, false),
    ("contact_detail_status", "not_contacted", "Chưa tiếp cận", 5, false),
    ("contact_detail_status", "other", "Khác", 6, false),
];

/// Cột bảng việc mặc định (tên, is_done).
const KANBAN_COLUMNS: &[(&str, bool)] = &[("Cần làm", false), ("Đang làm", false), ("Xong", true)];

/// Lỗi tạo tổ chức.
#[derive(Debug, thiserror::Error)]
pub enum ProvisionError {
    /// Email đã là tài khoản (409).
    #[error("Email này đã được dùng trên Trinity")]
    EmailTaken,
    /// Chủ sở hữu đã đủ số công ty của gói (403, câu tiếng Việt trong [`PlanLimit::message`]).
    #[error("{}", .0.message())]
    PlanLimit(PlanLimit),
    #[error(transparent)]
    Db(#[from] DbError),
    #[error(transparent)]
    Sqlx(#[from] sqlx::Error),
    #[error("băm mật khẩu lỗi: {0}")]
    Hash(String),
}

/// Dữ liệu đăng ký.
#[derive(Debug, Clone)]
pub struct ProvisionInput {
    pub company_name: String,
    pub admin_email: String,
    pub admin_password: String,
    pub admin_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProvisionResult {
    pub company: OrgRef,
    pub admin_user_id: i32,
}

/// Kiểm mật khẩu với băm bcrypt (cho test và đăng nhập sau này).
pub fn verify_password(password: &str, hash: &str) -> bool {
    bcrypt::verify(password, hash).unwrap_or(false)
}

/// `str.slice(0, n)` của JS (đơn vị UTF-16, không cắt đôi ký tự).
fn js_slice(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// `String.prototype.trim` của JS (không gồm U+0085, có BOM).
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// Tạo tổ chức mới với chủ sở hữu là người đăng ký. Chạy trong task riêng (`tokio::spawn`) và được chờ ở đây: handler
/// HTTP bị huỷ giữa chừng thì giao dịch vẫn chạy tới cùng (commit hoặc rollback).
pub async fn provision_company(
    db: &Db,
    platform: &Platform,
    input: &ProvisionInput,
) -> Result<ProvisionResult, ProvisionError> {
    let (db, platform, input) = (db.clone(), platform.clone(), input.clone());
    tokio::spawn(async move { provision_inner(&db, &platform, &input).await })
        .await
        .map_err(|e| ProvisionError::Hash(format!("tác vụ tạo tổ chức dừng bất thường: {e}")))?
}

async fn provision_inner(
    db: &Db,
    platform: &Platform,
    input: &ProvisionInput,
) -> Result<ProvisionResult, ProvisionError> {
    let email = js_trim(&input.admin_email).to_lowercase();
    let company_name = js_slice(js_trim(&input.company_name), 200).to_owned();
    let admin_name = {
        let n = js_slice(js_trim(&input.admin_name), 200);
        if n.is_empty() { "Quản trị viên" } else { n }.to_owned()
    };
    // Kiểm trước khi băm (chậm, CPU): email đã có thì khỏi tốn băm. Kiểm lại dưới khoá bên dưới.
    if platform.user_id_by_email(&email).await?.is_some() {
        return Err(ProvisionError::EmailTaken);
    }
    let pw = input.admin_password.clone();
    let password_hash = tokio::task::spawn_blocking(move || bcrypt::hash(pw, 10))
        .await
        .map_err(|e| ProvisionError::Hash(e.to_string()))?
        .map_err(|e| ProvisionError::Hash(e.to_string()))?;

    let mut tx = db.platform().begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1::int, hashtext($2))")
        .bind(SIGNUP_LOCK)
        .bind(&email)
        .execute(&mut *tx)
        .await?;
    let taken: Option<i32> = sqlx::query_scalar("SELECT id FROM users WHERE lower(email) = $1")
        .bind(&email)
        .fetch_optional(&mut *tx)
        .await?;
    if taken.is_some() {
        return Err(ProvisionError::EmailTaken);
    }
    let org_id: i64 = sqlx::query_scalar("INSERT INTO orgs (name, plan) VALUES ($1, $2) RETURNING id")
        .bind(&company_name)
        .bind(DEFAULT_SIGNUP_PLAN)
        .fetch_one(&mut *tx)
        .await?;
    let company = OrgRef::new(org_id)?;
    // Người dùng tạo trên kết nối platform (chưa gắn tổ chức: trigger không tự thêm thành viên), rồi gắn tổ chức mới
    // cho phần còn lại của giao dịch (`is_local`).
    let user_id: i32 = sqlx::query_scalar(
        "INSERT INTO users (email, password_hash, password_updated_at, full_name, status, updated_at)
         VALUES ($1, $2, now(), $3, 'active', now()) RETURNING id",
    )
    .bind(&email)
    .bind(&password_hash)
    .bind(&admin_name)
    .fetch_one(&mut *tx)
    .await?;
    plans::ensure_free(&mut tx, &email).await?;
    sqlx::query("INSERT INTO org_members (org_id, user_id, role, last_used_at) VALUES ($1, $2, 'owner', now())")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE orgs SET created_by = $2 WHERE id = $1")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT set_config('app.org_id', $1, true)")
        .bind(org_id.to_string())
        .execute(&mut *tx)
        .await?;
    seed(&mut tx, user_id, &company_name).await?;
    tx.commit().await?;
    platform.forget_company(Some(company.id()));
    Ok(ProvisionResult {
        company,
        admin_user_id: user_id,
    })
}

/// Người đã có tài khoản tạo thêm một tổ chức (mình là chủ sở hữu, gói đăng ký mặc định), cùng dữ liệu đầu như đăng ký.
/// Tổ chức mới thành tổ chức dùng gần nhất của người đó.
pub async fn create_org(db: &Db, platform: &Platform, user_id: i32, name: &str) -> Result<OrgRef, ProvisionError> {
    let name = js_slice(js_trim(name), 200).to_owned();
    let mut tx = db.platform().begin().await?;
    // Khoá theo người dùng: hai lượt tạo công ty đồng thời của cùng một chủ nối tiếp nhau nên không vượt số công ty của gói.
    sqlx::query("SELECT pg_advisory_xact_lock($1::int, $2::int)")
        .bind(SIGNUP_LOCK)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    if let Some(limit) = plans::org_limit_hit(&mut tx, Some(user_id)).await? {
        return Err(ProvisionError::PlanLimit(limit));
    }
    let org_id: i64 = sqlx::query_scalar("INSERT INTO orgs (name, plan, created_by) VALUES ($1, $2, $3) RETURNING id")
        .bind(&name)
        .bind(DEFAULT_SIGNUP_PLAN)
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;
    let org = OrgRef::new(org_id)?;
    sqlx::query("INSERT INTO org_members (org_id, user_id, role, last_used_at) VALUES ($1, $2, 'owner', now())")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT set_config('app.org_id', $1, true)")
        .bind(org_id.to_string())
        .execute(&mut *tx)
        .await?;
    seed(&mut tx, user_id, &name).await?;
    tx.commit().await?;
    platform.forget_company(Some(org.id()));
    Ok(org)
}

/// Dữ liệu đầu của tổ chức mới, trên giao dịch đã đặt `app.org_id`.
async fn seed(conn: &mut PgConnection, user_id: i32, company_name: &str) -> Result<(), sqlx::Error> {
    for (group, value, label, order, is_system) in SETTING_OPTIONS {
        sqlx::query(
            "INSERT INTO setting_options (group_key, value, label, sort_order, is_active, is_system, updated_at)
             VALUES ($1, $2, $3, $4, true, $5, now())",
        )
        .bind(group)
        .bind(value)
        .bind(label)
        .bind(order)
        .bind(is_system)
        .execute(&mut *conn)
        .await?;
    }
    // Bảng việc mặc định (`seedDefaultKanbanBoard`: tổ chức mới chưa có bảng nào).
    let (board_id,): (i32,) = sqlx::query_as(
        "INSERT INTO kanban_boards (name, description, created_by, updated_at) VALUES ($1, $2, $3, now()) RETURNING id",
    )
    .bind("Việc của tôi")
    .bind("Bảng công việc mặc định: Cần làm → Đang làm → Xong.")
    .bind(user_id)
    .fetch_one(&mut *conn)
    .await?;
    for (i, (name, is_done)) in KANBAN_COLUMNS.iter().enumerate() {
        sqlx::query(
            "INSERT INTO kanban_columns (board_id, name, position, is_done, updated_at) VALUES ($1, $2, $3, $4, now())",
        )
        .bind(board_id)
        .bind(name)
        .bind(KANBAN_POSITION_GAP * (i as f64 + 1.0))
        .bind(is_done)
        .execute(&mut *conn)
        .await?;
    }
    for (key, value) in [("company_name", company_name), ("org_plan", DEFAULT_SIGNUP_PLAN)] {
        sqlx::query(
            "INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())
             ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
        )
        .bind(key)
        .bind(value)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cat_nhu_js() {
        assert_eq!(js_slice("abc", 2), "ab");
        assert_eq!(js_slice("😀😀", 2), "😀");
        assert_eq!(js_trim("\u{feff} x \n"), "x");
    }
}
