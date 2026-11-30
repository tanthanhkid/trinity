//! Đăng ký tổ chức và lời mời thành viên (mô hình Claude Team, PR C; docs/thanh-vien.md).
//!
//! Lời mời: token = 32 byte ngẫu nhiên base64url, DB chỉ giữ SHA-256; hết hạn sau 7 ngày, dùng một lần, huỷ/gửi lại được; vai trò
//! `admin` hoặc `member`; mỗi lời mời còn nhận được giữ một chỗ trong `maxUsers` của gói. Mời nhiều email một lượt; có mailer thì
//! gửi thư mời (link `/invite/<token>`).
//!
//! Nhận lời mời phải chứng minh đúng email được mời: đang đăng nhập bằng tài khoản có email đó (mã email hay Google đều được),
//! hoặc nhập mã 6 số gửi tới email đó (`/auth/invitations/send-code`). Email chưa có tài khoản ⇒ tạo tài khoản sau khi xác
//! nhận; đã có tài khoản (kể cả đang ở tổ chức khác) ⇒ thêm tư cách thành viên, người đó thuộc nhiều tổ chức.
//!
//! **Thứ tự khoá**: khoá advisory của tổ chức (`USER_SLOT_LOCK`, id tổ chức) là câu ĐẦU của mọi giao dịch đụng lời mời hay đếm chỗ
//! (tạo, huỷ, gửi lại, nhận, thêm người), rồi mới tới dòng lời mời: không thể khoá chéo nhau.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::TimeDelta;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::types::chrono::{DateTime, Utc};
use sqlx::{AssertSqlSafe, PgConnection};
use trinity_auth::{OrgRole, password};
use trinity_db::provision::{ProvisionError, ProvisionInput, provision_company};
use trinity_db::{CompanyRef, TenantTx};
use trinity_kernel::error::HttpError;
use trinity_mail::template::invitation_mail;

use crate::{AuthFail, AuthService, LoginReason, Res, internal, login::mask_email};

pub const INVITE_TTL_DAYS: i64 = 7;
/// Khoá advisory "đếm chỗ trống rồi thêm người" (khoá đôi: loại khoá + id tổ chức).
pub const USER_SLOT_LOCK: i32 = 726_354_004;
/// 409 khi mời lại (hoặc nhận lời mời của) người đang bị khoá trong công ty: mở khoá thay vì mời lại (docs/chinh-sach-goi.md §5).
pub const LOCKED_MEMBER_MESSAGE: &str = "Người này đang bị khoá trong công ty — hãy mở khoá thay vì mời lại.";
pub const INVITATION_GONE_MESSAGE: &str =
    "Lời mời không còn hiệu lực (đã dùng, đã bị huỷ hoặc hết hạn). Hãy nhờ quản trị tổ chức gửi link mới.";
/// Số email tối đa mỗi lượt mời.
pub const MAX_EMAILS_PER_INVITE: usize = 50;

/// Lời mời "nhận được thật": còn hạn, chưa dùng/huỷ, người mời còn là Admin/Owner đang hoạt động của tổ chức.
pub const USABLE_INVITATION_SQL: &str = "
  i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  AND EXISTS (
    SELECT 1 FROM org_members m
     WHERE m.org_id = i.org_id AND m.user_id = i.invited_by AND m.role IN ('owner', 'admin')
       AND m.removed_at IS NULL AND m.status = 'active')";

/// `unusable` = còn hạn nhưng không nhận được nữa (người mời không còn là quản trị / bị khoá).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvitationStatus {
    Pending,
    Accepted,
    Revoked,
    Expired,
    Unusable,
}

impl InvitationStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Accepted => "accepted",
            Self::Revoked => "revoked",
            Self::Expired => "expired",
            Self::Unusable => "unusable",
        }
    }
}

pub fn invitation_status(
    accepted_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
    expires_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> InvitationStatus {
    if accepted_at.is_some() {
        InvitationStatus::Accepted
    } else if revoked_at.is_some() {
        InvitationStatus::Revoked
    } else if expires_at <= now {
        InvitationStatus::Expired
    } else {
        InvitationStatus::Pending
    }
}

pub fn hash_invite_token(raw: &str) -> String {
    let d = Sha256::digest(raw.as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

/// Token lời mời: 32 byte ngẫu nhiên base64url. Không mang tổ chức: tổ chức nằm ở dòng `org_invitations` (tra theo mã băm).
pub fn new_invite_token() -> Result<String, String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| format!("không đọc được nguồn ngẫu nhiên của hệ điều hành: {e}"))?;
    Ok(URL_SAFE_NO_PAD.encode(b))
}

/// Đường dẫn trang nhận lời mời trên web.
pub fn invite_path(token: &str) -> String {
    format!("/invite/{token}")
}

fn iso(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Vai trò mời được: `admin` hoặc `member` (Owner chỉ có bằng chuyển quyền chủ).
pub fn parse_invite_role(s: &str) -> Option<OrgRole> {
    match OrgRole::parse(s.trim()) {
        Some(r @ (OrgRole::Admin | OrgRole::Member)) => Some(r),
        _ => None,
    }
}

/// Id vai trò của API cũ (`/auth/invitations/roles`): 1 = Quản trị, 2 = Thành viên. Web cũ gửi `role_id`; web mới gửi `role`.
pub const LEGACY_ADMIN_ROLE_ID: i32 = 1;
pub const LEGACY_MEMBER_ROLE_ID: i32 = 2;

pub fn role_from_legacy_id(id: i32) -> Option<OrgRole> {
    match id {
        LEGACY_ADMIN_ROLE_ID => Some(OrgRole::Admin),
        LEGACY_MEMBER_ROLE_ID => Some(OrgRole::Member),
        _ => None,
    }
}

fn legacy_role_id(role: OrgRole) -> i32 {
    if role.is_admin() {
        LEGACY_ADMIN_ROLE_ID
    } else {
        LEGACY_MEMBER_ROLE_ID
    }
}

/// Người thực hiện (đã xác thực, đã có vai trò).
#[derive(Debug, Clone)]
pub struct Actor {
    pub user_id: i32,
    pub company: CompanyRef,
    pub role: OrgRole,
}

/// Giờ của DB (`now()`, ổn định suốt giao dịch). Mọi so sánh hạn dùng MỘT đồng hồ này.
async fn db_now(conn: &mut PgConnection) -> Res<DateTime<Utc>> {
    sqlx::query_scalar("SELECT now()")
        .fetch_one(conn)
        .await
        .map_err(|e| fail_sql("giờ DB", e))
}

fn fail_sql(what: &str, e: sqlx::Error) -> AuthFail {
    internal(what, e)
}

fn gone() -> AuthFail {
    HttpError::nest(410, Some(INVITATION_GONE_MESSAGE.into())).into()
}

fn conflict(msg: &str) -> AuthFail {
    HttpError::conflict(msg).into()
}

pub fn user_limit_message(max: i64) -> String {
    format!("Gói hiện tại tối đa {max} người, liên hệ để nâng gói.")
}

/// Lấy khoá advisory số chỗ của tổ chức đến hết giao dịch. Gọi TRƯỚC khi đụng lời mời / đếm chỗ.
pub async fn lock_user_slots(conn: &mut PgConnection, company: CompanyRef) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock($1::int, $2::int)")
        .bind(USER_SLOT_LOCK)
        .bind(company.id())
        .execute(conn)
        .await?;
    Ok(())
}

/// Chặn thêm người khi `thành viên đang hoạt động + lời mời đang chờ` đã đạt `maxUsers` của gói (`custom` = không giới hạn).
/// PHẢI gọi trong giao dịch và TRƯỚC khi ghi người mới (lấy khoá advisory đến hết giao dịch).
pub async fn assert_user_slot_available(conn: &mut PgConnection, company: CompanyRef) -> Res<()> {
    lock_user_slots(conn, company)
        .await
        .map_err(|e| fail_sql("khoá chỗ", e))?;
    let Some(max) = trinity_db::plans::org_max_users(conn)
        .await
        .map_err(|e| fail_sql("gói", e))?
    else {
        return Ok(());
    };
    let active = trinity_rbac::membership::active_count(conn)
        .await
        .map_err(|e| fail_sql("đếm người", e))?;
    let pending: i64 = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT count(*)::bigint FROM org_invitations i WHERE {USABLE_INVITATION_SQL}"
    )))
    .fetch_one(&mut *conn)
    .await
    .map_err(|e| fail_sql("đếm lời mời", e))?;
    if active + pending >= max {
        return Err(conflict(&user_limit_message(max)));
    }
    Ok(())
}

/// Vai trò mời được (API cũ `GET /auth/invitations/roles`).
pub fn invitable_roles() -> Value {
    json!({ "data": [
        { "id": LEGACY_ADMIN_ROLE_ID, "key": "admin", "name": OrgRole::Admin.label(), "is_system": true },
        { "id": LEGACY_MEMBER_ROLE_ID, "key": "member", "name": OrgRole::Member.label(), "is_system": false },
    ] })
}

#[derive(Debug, sqlx::FromRow)]
pub(crate) struct InvRow {
    pub(crate) id: i32,
    pub(crate) email: String,
    role: String,
    expires_at: DateTime<Utc>,
    accepted_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
    pub(crate) created_by: Option<i32>,
    created_at: DateTime<Utc>,
}

impl InvRow {
    fn role(&self) -> OrgRole {
        parse_invite_role(&self.role).unwrap_or(OrgRole::Member)
    }
}

const INV_COLS: &str = "id, email, role, expires_at, accepted_at, revoked_at, invited_by AS created_by, created_at";

/// Thêm người trực tiếp cho một email đang có lời mời chờ: lời mời đó hết ý nghĩa, huỷ nó TRONG giao dịch thêm người và TRƯỚC khi
/// kiểm chỗ (không thì email đó tính hai chỗ).
pub async fn revoke_pending_invitations_for_email(tx: &mut TenantTx, email: &str) -> Res<()> {
    let company = tx.company();
    lock_user_slots(tx, company)
        .await
        .map_err(|e| fail_sql("khoá chỗ", e))?;
    sqlx::query(
        "UPDATE org_invitations SET revoked_at = now()
          WHERE lower(email) = lower($1) AND accepted_at IS NULL AND revoked_at IS NULL",
    )
    .bind(email.trim())
    .execute(&mut **tx)
    .await
    .map_err(|e| fail_sql("huỷ lời mời", e))?;
    Ok(())
}

/// Người mời bị khoá/xoá/hạ vai trò: các lời mời còn chờ của họ chết cùng. Khoá advisory trước, dòng lời mời sau.
pub async fn revoke_pending_invitations_by(tx: &mut TenantTx, user_id: i32) -> Res<()> {
    let company = tx.company();
    lock_user_slots(tx, company)
        .await
        .map_err(|e| fail_sql("khoá chỗ", e))?;
    sqlx::query("UPDATE org_invitations SET revoked_at = now() WHERE invited_by = $1 AND accepted_at IS NULL AND revoked_at IS NULL")
        .bind(user_id)
        .execute(&mut **tx)
        .await
        .map_err(|e| fail_sql("huỷ lời mời", e))?;
    Ok(())
}

/// Cách người nhận lời mời chứng minh mình là chủ email được mời.
#[derive(Debug, Clone)]
pub enum InviteProof<'a> {
    /// API cũ: đặt mật khẩu (tài khoản mới) hoặc nhập đúng mật khẩu (tài khoản đã có).
    Password(&'a str),
    /// Mã 6 số gửi tới email của lời mời.
    Code(&'a str),
    /// Đang đăng nhập (token hợp lệ) bằng tài khoản này: email của tài khoản phải trùng email được mời.
    User(i32),
}

/// Một email trong lượt mời và kết quả của nó.
fn invite_error(email: &str, message: &str) -> Value {
    json!({ "email": email, "error": message })
}

/// Câu lỗi (chuỗi) của một `HttpError`, để gom vào danh sách kết quả của lượt mời.
fn message_of(e: &HttpError) -> String {
    match e.body().message {
        trinity_kernel::error::Message::One(s) => s,
        trinity_kernel::error::Message::Many(v) => v.join("; "),
    }
}

fn basic_email_ok(email: &str) -> bool {
    let e = email.trim();
    let Some((local, domain)) = e.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && e.len() <= 255
        && !e.chars().any(char::is_whitespace)
}

impl AuthService {
    pub(crate) async fn tenant_tx(&self, company: CompanyRef) -> Res<TenantTx> {
        self.db
            .tenant(company)
            .await
            .map_err(|e| internal("tenant", e))?
            .begin()
            .await
            .map_err(|e| internal("begin", e))
    }

    /// Tổ chức của lời mời theo token (tra mã băm ở bảng toàn cục `org_invitations`); token lạ hoặc tổ chức ngưng hoạt
    /// động ⇒ `None`.
    pub(crate) async fn invite_token_company(&self, raw: &str) -> Res<Option<CompanyRef>> {
        let org: Option<i64> = {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            sqlx::query_scalar("SELECT org_id FROM org_invitations WHERE token_hash = $1")
                .bind(hash_invite_token(raw))
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| fail_sql("lời mời theo token", e))?
        };
        let Some(org) = org else { return Ok(None) };
        self.platform
            .active_company(org)
            .await
            .map_err(|e| internal("tổ chức của token", e))
    }

    async fn org_name(&self, company: CompanyRef) -> Res<String> {
        Ok(self
            .platform
            .company(company.id())
            .await
            .map_err(|e| internal("tổ chức", e))?
            .map(|r| r.name)
            .unwrap_or_default())
    }

    /// Email của một tài khoản (bảng toàn cục, không phụ thuộc tổ chức).
    async fn account_email(&self, user_id: i32) -> Res<Option<String>> {
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| fail_sql("email tài khoản", e))
    }

    /// Gửi thư mời (nền; lỗi SMTP chỉ ghi log). Trả `true` nếu có mailer để gửi.
    async fn send_invitation_mail(
        &self,
        company: CompanyRef,
        inviter: i32,
        email: &str,
        role: OrgRole,
        token: &str,
    ) -> bool {
        let Some(mailer) = self.login_options().mailer.clone() else {
            return false;
        };
        let org = self.org_name(company).await.unwrap_or_default();
        let inviter_name = match self.conn(company).await {
            Ok(mut c) => sqlx::query_scalar::<_, String>("SELECT full_name FROM users WHERE id = $1")
                .bind(inviter)
                .fetch_optional(&mut *c)
                .await
                .ok()
                .flatten()
                .unwrap_or_default(),
            Err(_) => String::new(),
        };
        let inviter_name = if inviter_name.trim().is_empty() {
            "Quản trị tổ chức".to_owned()
        } else {
            inviter_name
        };
        let link = self
            .login_options()
            .public_url
            .as_deref()
            .map(|base| format!("{base}{}", invite_path(token)));
        let mail = invitation_mail(
            email,
            &org,
            &inviter_name,
            role.label(),
            link.as_deref(),
            u32::try_from(INVITE_TTL_DAYS).unwrap_or(7),
        );
        let to = mask_email(email);
        tokio::spawn(async move {
            if let Err(e) = mailer.send(mail).await {
                tracing::error!("[auth] gửi thư mời tới {to} lỗi: {e}");
            }
        });
        true
    }

    /// Tạo một lời mời trong giao dịch đã khoá chỗ. `Err` mang câu lỗi cho email này (không huỷ cả lượt).
    async fn invite_one(&self, tx: &mut TenantTx, actor: &Actor, email: &str, role: OrgRole) -> Res<(Value, String)> {
        let company = actor.company;
        let now = db_now(tx).await?;
        // Đã là thành viên đang hoạt động ⇒ không mời nữa. (Đã bị xoá ⇒ mời lại được: nhận lời mời thì hoạt động lại. Đang bị khoá ⇒ 409, mở khoá thay vì mời lại.)
        let member: Option<(Option<DateTime<Utc>>, String)> = sqlx::query_as(
            "SELECT m.removed_at, m.status FROM org_members m JOIN users u ON u.id = m.user_id
              WHERE m.org_id = trinity_org_id() AND lower(u.email) = lower($1)",
        )
        .bind(email)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| fail_sql("thành viên theo email", e))?;
        if matches!(member, Some((None, ref st)) if st == "active") {
            return Err(conflict("Email này đã là thành viên của tổ chức"));
        }
        if matches!(member, Some((None, ref st)) if st != "active") {
            return Err(conflict(LOCKED_MEMBER_MESSAGE));
        }
        // Mời lại cùng email = thay lời mời cũ (link cũ chết) TRƯỚC khi đếm chỗ (không thì email đó tính hai chỗ).
        sqlx::query(
            "UPDATE org_invitations SET revoked_at = $2
              WHERE lower(email) = lower($1) AND accepted_at IS NULL AND revoked_at IS NULL",
        )
        .bind(email)
        .bind(now)
        .execute(&mut **tx)
        .await
        .map_err(|e| fail_sql("huỷ lời mời cũ", e))?;
        assert_user_slot_available(tx, company).await?;
        let token = new_invite_token().map_err(|e| internal("token", e))?;
        let expires = now + TimeDelta::days(INVITE_TTL_DAYS);
        let (id, created_at): (i32, DateTime<Utc>) = sqlx::query_as(
            "INSERT INTO org_invitations (email, token_hash, expires_at, invited_by, role)
             VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at",
        )
        .bind(email)
        .bind(hash_invite_token(&token))
        .bind(expires)
        .bind(actor.user_id)
        .bind(role.as_str())
        .fetch_one(&mut **tx)
        .await
        .map_err(|e| fail_sql("tạo lời mời", e))?;
        Ok((
            json!({
                "id": id,
                "email": email,
                "role": role.as_str(),
                "role_id": legacy_role_id(role),
                "role_name": role.label(),
                "status": "pending",
                "expires_at": iso(expires),
                "created_at": iso(created_at),
                "token": token,
                "path": invite_path(&token),
            }),
            token,
        ))
    }

    /// `POST /org/invitations`: mời nhiều email một lượt với cùng vai trò. Mỗi email một kết quả (`invited` hoặc `errors`);
    /// hết chỗ của gói ở email nào thì email đó và các email sau báo lỗi. Token gốc chỉ có ở lần này (DB không giữ).
    pub async fn create_invitations(&self, actor: &Actor, emails: &[String], role: OrgRole) -> Res<Value> {
        let mut seen = std::collections::BTreeSet::new();
        let mut list: Vec<String> = Vec::new();
        for e in emails {
            let e = e.trim().to_lowercase();
            if !e.is_empty() && seen.insert(e.clone()) {
                list.push(e);
            }
        }
        if list.is_empty() {
            return Err(HttpError::bad_request("Cần ít nhất một email").into());
        }
        if list.len() > MAX_EMAILS_PER_INVITE {
            return Err(HttpError::bad_request(format!("Mỗi lượt mời tối đa {MAX_EMAILS_PER_INVITE} email")).into());
        }
        let mut invited = Vec::new();
        let mut errors = Vec::new();
        for email in list {
            if !basic_email_ok(&email) {
                errors.push(invite_error(&email, "Email không hợp lệ"));
                continue;
            }
            // Mỗi email một giao dịch: email lỗi (đã là thành viên, hết chỗ) không làm hỏng email khác.
            let mut tx = self.tenant_tx(actor.company).await?;
            lock_user_slots(&mut tx, actor.company)
                .await
                .map_err(|e| fail_sql("khoá chỗ", e))?;
            match self.invite_one(&mut tx, actor, &email, role).await {
                Ok((mut v, token)) => {
                    tx.commit().await.map_err(|e| internal("commit", e))?;
                    let sent = self
                        .send_invitation_mail(actor.company, actor.user_id, &email, role, &token)
                        .await;
                    v["email_sent"] = json!(sent);
                    invited.push(v);
                }
                Err(e) if e.error().status() < 500 => {
                    errors.push(invite_error(&email, &message_of(e.error())));
                }
                Err(e) => return Err(e),
            }
        }
        Ok(json!({ "invited": invited, "errors": errors }))
    }

    /// `POST /auth/invitations` (API cũ, một email): lỗi trả thẳng như trước.
    pub async fn create_invitation(&self, actor: &Actor, email: &str, role: OrgRole) -> Res<Value> {
        let email = email.trim().to_lowercase();
        let mut tx = self.tenant_tx(actor.company).await?;
        lock_user_slots(&mut tx, actor.company)
            .await
            .map_err(|e| fail_sql("khoá chỗ", e))?;
        let (mut v, token) = self.invite_one(&mut tx, actor, &email, role).await?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        let sent = self
            .send_invitation_mail(actor.company, actor.user_id, &email, role, &token)
            .await;
        v["email_sent"] = json!(sent);
        Ok(v)
    }

    /// `GET /org/invitations` (và `/auth/invitations`): mới nhất trước; `pending_only` = chỉ cái còn hiệu lực.
    pub async fn list_invitations(&self, company: CompanyRef, pending_only: bool, limit: Option<i64>) -> Res<Value> {
        let mut c = self.conn(company).await?;
        let now = db_now(&mut c).await?;
        let limit = limit.unwrap_or(100).clamp(1, 200);
        let rows: Vec<InvRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {INV_COLS} FROM org_invitations
             WHERE (NOT $1 OR (accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()))
             ORDER BY id DESC LIMIT {limit}"
        )))
        .bind(pending_only)
        .fetch_all(&mut *c)
        .await
        .map_err(|e| fail_sql("danh sách lời mời", e))?;
        let usable: std::collections::HashSet<i32> = sqlx::query_scalar::<_, i32>(AssertSqlSafe(format!(
            "SELECT i.id FROM org_invitations i WHERE {USABLE_INVITATION_SQL}"
        )))
        .fetch_all(&mut *c)
        .await
        .map_err(|e| fail_sql("lời mời nhận được", e))?
        .into_iter()
        .collect();
        let inviter_ids: Vec<i32> = rows.iter().filter_map(|r| r.created_by).collect();
        let names: std::collections::HashMap<i32, String> =
            sqlx::query_as::<_, (i32, String)>("SELECT id, full_name FROM users WHERE id = ANY($1)")
                .bind(&inviter_ids)
                .fetch_all(&mut *c)
                .await
                .map_err(|e| fail_sql("người mời", e))?
                .into_iter()
                .collect();
        let data: Vec<Value> = rows
            .iter()
            .map(|r| {
                let mut st = invitation_status(r.accepted_at, r.revoked_at, r.expires_at, now);
                if st == InvitationStatus::Pending && !usable.contains(&r.id) {
                    st = InvitationStatus::Unusable;
                }
                let role = r.role();
                json!({
                    "id": r.id,
                    "email": r.email,
                    "role": role.as_str(),
                    "role_id": legacy_role_id(role),
                    "role_name": role.label(),
                    "status": st.as_str(),
                    "invited_by": r.created_by,
                    "invited_by_name": r.created_by.and_then(|id| names.get(&id)),
                    "expires_at": iso(r.expires_at),
                    "created_at": iso(r.created_at),
                })
            })
            .collect();
        Ok(json!({ "data": data }))
    }

    async fn pending_by_id(&self, tx: &mut TenantTx, id: i32) -> Res<InvRow> {
        let row: Option<InvRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {INV_COLS} FROM org_invitations WHERE id = $1"
        )))
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| fail_sql("lời mời", e))?;
        // Lời mời của tổ chức khác không hiện (RLS) ⇒ 404 như chưa từng có.
        let Some(row) = row else {
            return Err(HttpError::not_found("Không tìm thấy lời mời").into());
        };
        let now = db_now(tx).await?;
        if invitation_status(row.accepted_at, row.revoked_at, row.expires_at, now) != InvitationStatus::Pending {
            return Err(conflict("Lời mời này không còn hiệu lực"));
        }
        Ok(row)
    }

    /// `DELETE /org/invitations/:id` (và `POST /auth/invitations/:id/revoke`): huỷ lời mời còn hiệu lực (link chết ngay).
    pub async fn revoke_invitation(&self, company: CompanyRef, id: i32) -> Res<Value> {
        let mut tx = self.tenant_tx(company).await?;
        lock_user_slots(&mut tx, company)
            .await
            .map_err(|e| fail_sql("khoá chỗ", e))?;
        self.pending_by_id(&mut tx, id).await?;
        sqlx::query(
            "UPDATE org_invitations SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL",
        )
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| fail_sql("huỷ lời mời", e))?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        Ok(json!({ "message": "Đã huỷ lời mời" }))
    }

    /// `POST /org/invitations/:id/resend`: đổi token (link cũ chết), gia hạn 7 ngày tính từ bây giờ, gửi lại thư.
    pub async fn resend_invitation(&self, actor: &Actor, id: i32) -> Res<Value> {
        let mut tx = self.tenant_tx(actor.company).await?;
        lock_user_slots(&mut tx, actor.company)
            .await
            .map_err(|e| fail_sql("khoá chỗ", e))?;
        let row = self.pending_by_id(&mut tx, id).await?;
        let now = db_now(&mut tx).await?;
        let token = new_invite_token().map_err(|e| internal("token", e))?;
        let expires = now + TimeDelta::days(INVITE_TTL_DAYS);
        // Người gửi lại thành người mời (lời mời của quản trị đã bị hạ vai trò sống lại theo người gửi lại).
        sqlx::query("UPDATE org_invitations SET token_hash = $2, expires_at = $3, invited_by = $4 WHERE id = $1")
            .bind(id)
            .bind(hash_invite_token(&token))
            .bind(expires)
            .bind(actor.user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| fail_sql("gửi lại lời mời", e))?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        let role = row.role();
        let sent = self
            .send_invitation_mail(actor.company, actor.user_id, &row.email, role, &token)
            .await;
        Ok(json!({
            "id": id,
            "email": row.email,
            "role": role.as_str(),
            "status": "pending",
            "expires_at": iso(expires),
            "token": token,
            "path": invite_path(&token),
            "email_sent": sent,
        }))
    }

    /// Tìm lời mời còn hiệu lực theo token gốc; không có hoặc không còn hiệu lực ⇒ 410.
    pub(crate) async fn find_pending_invitation(&self, company: CompanyRef, raw: &str) -> Res<InvRow> {
        let mut c = self.conn(company).await?;
        let row: Option<InvRow> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {INV_COLS} FROM org_invitations i WHERE i.token_hash = $1 AND {USABLE_INVITATION_SQL}"
        )))
        .bind(hash_invite_token(raw))
        .fetch_optional(&mut *c)
        .await
        .map_err(|e| fail_sql("lời mời", e))?;
        row.ok_or_else(gone)
    }

    /// `POST /auth/invitations/preview` (API cũ, công khai): tên tổ chức, email, vai trò.
    pub async fn preview_invitation(&self, raw_token: &str) -> Res<Value> {
        let token = raw_token.trim();
        let Some(company) = self.invite_token_company(token).await? else {
            return Err(gone());
        };
        let inv = self.find_pending_invitation(company, token).await?;
        Ok(json!({
            "company_name": self.org_name(company).await?,
            "email": inv.email,
            "role_name": inv.role().label(),
            "expires_at": iso(inv.expires_at),
        }))
    }

    /// `GET /invite/:token` (công khai): tên tổ chức, người mời, email đã che, vai trò, hạn, và email đó đã có tài khoản chưa
    /// (để web chọn "đăng nhập" hay "xác nhận email"). Token sai/hết hạn/đã dùng/đã huỷ đều cùng một câu 410.
    pub async fn invite_preview(&self, raw_token: &str) -> Res<Value> {
        let token = raw_token.trim();
        let Some(company) = self.invite_token_company(token).await? else {
            return Err(gone());
        };
        let inv = self.find_pending_invitation(company, token).await?;
        let inviter: Option<String> = match inv.created_by {
            Some(id) => {
                let mut c = self.conn(company).await?;
                sqlx::query_scalar("SELECT full_name FROM users WHERE id = $1")
                    .bind(id)
                    .fetch_optional(&mut *c)
                    .await
                    .map_err(|e| fail_sql("người mời", e))?
            }
            None => None,
        };
        let has_account = self
            .platform
            .user_id_by_email(&inv.email)
            .await
            .map_err(|e| internal("tài khoản", e))?
            .is_some();
        let role = inv.role();
        Ok(json!({
            "org": { "id": company.id(), "name": self.org_name(company).await? },
            "inviter_name": inviter,
            "email_masked": mask_email(&inv.email),
            "role": role.as_str(),
            "role_name": role.label(),
            "expires_at": iso(inv.expires_at),
            "has_account": has_account,
        }))
    }

    /// Nhận lời mời rồi đăng nhập vào tổ chức của lời mời. Dùng một lần: đánh dấu bằng UPDATE có điều kiện nên hai lần bấm cùng
    /// lúc chỉ một lần thắng. `full_name` chỉ dùng khi phải tạo tài khoản mới.
    pub async fn accept_invitation_with(
        &self,
        token: &str,
        full_name: &str,
        proof: InviteProof<'_>,
        ip: Option<&str>,
        ip_trusted: bool,
    ) -> Res<Value> {
        // IP không tin được: không gộp mọi người vào một xô IP peer; khoá theo token (băm) + một trần chung cao hơn.
        let token = token.trim();
        let token_key: String = hash_invite_token(token).chars().take(24).collect();
        let keys: Vec<String> = if ip_trusted {
            vec![format!("invite:{}", ip.unwrap_or("unknown"))]
        } else {
            vec![
                format!("invite-untrusted:{token_key}"),
                "invite-untrusted-all".to_owned(),
            ]
        };
        if keys.iter().any(|k| self.enforce_rate_limit(k).is_some()) {
            return Err(HttpError::new(429, "Quá nhiều lần thử, vui lòng thử lại sau").into());
        }
        let record_failure = |this: &Self| {
            let now = Self::now();
            let mut l = this.limiter();
            for k in &keys {
                l.record_attempt(k, now);
            }
        };
        let Some(company) = self.invite_token_company(token).await? else {
            record_failure(self);
            return Err(gone());
        };
        let inv = match self.find_pending_invitation(company, token).await {
            Ok(i) => i,
            Err(e) => {
                record_failure(self);
                return Err(e);
            }
        };
        let email = Self::norm_email(&inv.email);
        let existing = self
            .platform
            .user_id_by_email(&email)
            .await
            .map_err(|e| internal("tài khoản", e))?;
        let mut challenge = None;
        let mut new_password_hash = String::new();
        let method = match proof {
            InviteProof::User(uid) => {
                let mine = self.account_email(uid).await?;
                if mine.as_deref().map(Self::norm_email).as_deref() != Some(email.as_str()) {
                    return Err(HttpError::forbidden(format!(
                        "Lời mời này dành cho {}. Hãy đăng nhập bằng đúng email đó.",
                        mask_email(&email)
                    ))
                    .into());
                }
                "invite_session"
            }
            InviteProof::Code(code) => {
                if !self.email_login_enabled() {
                    return Err(HttpError::bad_request(
                        "Bản cài đặt này chưa gửi được mail: hãy đăng nhập rồi nhận lời mời",
                    )
                    .into());
                }
                match self.check_code(company, &email, "invite", Some(inv.id), code).await? {
                    crate::login::CodeCheck::Ok { id, .. } => challenge = Some(id),
                    crate::login::CodeCheck::Fail(e, _) => {
                        record_failure(self);
                        return Err(e);
                    }
                }
                "email_code"
            }
            InviteProof::Password(p) => {
                if existing.is_some() {
                    // Đã có tài khoản: mật khẩu phải khớp tài khoản đó (không đặt lại mật khẩu của người khác qua link mời).
                    let hash: Option<String> = {
                        let mut c = self
                            .db
                            .platform()
                            .acquire()
                            .await
                            .map_err(|e| internal("platform", e))?;
                        sqlx::query_scalar("SELECT password_hash FROM users WHERE lower(email) = lower($1)")
                            .bind(&email)
                            .fetch_optional(&mut *c)
                            .await
                            .map_err(|e| fail_sql("mật khẩu", e))?
                    };
                    if !crate::login::verify_password(p, hash.as_deref().unwrap_or("")).await {
                        record_failure(self);
                        return Err(
                            HttpError::conflict("Email này đã có tài khoản — hãy đăng nhập rồi nhận lời mời").into(),
                        );
                    }
                } else {
                    new_password_hash = password::hash(p.to_owned())
                        .await
                        .map_err(|e| internal("băm mật khẩu", e))?;
                }
                "password"
            }
        };
        let user_id = match self
            .accept_tx(company, &inv, existing, full_name, &new_password_hash, challenge)
            .await
        {
            Ok(id) => id,
            Err(e) => {
                if e.error().status() == 410 {
                    record_failure(self);
                }
                return Err(e);
            }
        };
        let user = self
            .find_by_id(company, user_id)
            .await?
            .ok_or_else(|| HttpError::nest(500, Some("Chưa nhận được lời mời, vui lòng thử lại".into())))?;
        self.complete_login(company, user, ip, method).await
    }

    /// Đăng nhập Google của email CHƯA có tài khoản mà đang có lời mời (#692). Email đã được Google xác minh (người gọi kiểm
    /// `email_verified`) và phải đúng email của lời mời. Có `token` (từ `next=/invite/<token>`) thì nhận đúng lời mời đó; token
    /// không còn hiệu lực hoặc không có token thì nhận lời mời còn hiệu lực MỚI NHẤT của email này. Không có lời mời nào ⇒
    /// `Ok(None)` (không tự tạo tài khoản). Tạo tài khoản + nhận lời mời + gắn danh tính Google trong cùng đường nhận như
    /// mã email (chỗ của gói, một lần dùng đều do `accept_tx`).
    pub(crate) async fn accept_invitation_via_google(
        &self,
        claims: &crate::google::IdClaims,
        token: Option<&str>,
        ip: Option<&str>,
    ) -> Res<Option<Value>> {
        let email = Self::norm_email(&claims.email);
        let mut found: Option<(CompanyRef, InvRow)> = None;
        if let Some(token) = token.map(str::trim).filter(|t| !t.is_empty())
            && let Some(company) = self.invite_token_company(token).await?
            && let Ok(inv) = self.find_pending_invitation(company, token).await
        {
            if Self::norm_email(&inv.email) != email {
                return Err(HttpError::forbidden(format!(
                    "Lời mời này dành cho {}. Hãy đăng nhập Google bằng đúng email đó.",
                    mask_email(&inv.email)
                ))
                .into());
            }
            found = Some((company, inv));
        }
        if found.is_none() {
            let orgs: Vec<i64> = {
                let mut c = self
                    .db
                    .platform()
                    .acquire()
                    .await
                    .map_err(|e| internal("platform", e))?;
                sqlx::query_scalar(
                    "SELECT org_id FROM org_invitations
                      WHERE lower(email) = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
                      ORDER BY created_at DESC, id DESC",
                )
                .bind(&email)
                .fetch_all(&mut *c)
                .await
                .map_err(|e| fail_sql("lời mời theo email", e))?
            };
            for org in orgs {
                let Some(company) = self
                    .platform
                    .active_company(org)
                    .await
                    .map_err(|e| internal("tổ chức của lời mời", e))?
                else {
                    continue;
                };
                let mut c = self.conn(company).await?;
                let inv: Option<InvRow> = sqlx::query_as(AssertSqlSafe(format!(
                    "SELECT {INV_COLS} FROM org_invitations i
                      WHERE lower(i.email) = $1 AND {USABLE_INVITATION_SQL}
                      ORDER BY i.created_at DESC, i.id DESC LIMIT 1"
                )))
                .bind(&email)
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| fail_sql("lời mời", e))?;
                if let Some(inv) = inv {
                    found = Some((company, inv));
                    break;
                }
            }
        }
        let Some((company, inv)) = found else { return Ok(None) };
        let existing = self
            .platform
            .user_id_by_email(&email)
            .await
            .map_err(|e| internal("tài khoản", e))?;
        let name = claims.name.as_deref().unwrap_or("");
        let user_id = self.accept_tx(company, &inv, existing, name, "", None).await?;
        let mut c = self.conn(company).await?;
        sqlx::query(
            "INSERT INTO user_identities (user_id, provider, subject, email) VALUES ($1, 'google', $2, $3)
             ON CONFLICT DO NOTHING",
        )
        .bind(user_id)
        .bind(&claims.sub)
        .bind(&email)
        .execute(&mut *c)
        .await
        .map_err(|e| fail_sql("gắn danh tính Google", e))?;
        drop(c);
        let user = self
            .find_by_id(company, user_id)
            .await?
            .ok_or_else(|| HttpError::nest(500, Some("Chưa nhận được lời mời, vui lòng thử lại".into())))?;
        self.complete_login(company, user, ip, "google").await.map(Some)
    }

    /// Lời mời đang chờ gửi tới `email` (mọi công ty còn hoạt động), mới nhất trước: cho màn «Chưa có công ty». Không lộ token.
    pub(crate) async fn pending_invitations_for(&self, email: &str) -> Res<Vec<Value>> {
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        type Row = (i32, i64, String, String, DateTime<Utc>, Option<String>);
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT i.id, i.org_id, o.name, i.role, i.expires_at, u.full_name
               FROM org_invitations i
               JOIN orgs o ON o.id = i.org_id AND o.status = 'active'
               LEFT JOIN users u ON u.id = i.invited_by
              WHERE lower(i.email) = lower($1) AND {USABLE_INVITATION_SQL}
                AND NOT EXISTS (
                  SELECT 1 FROM org_members lm JOIN users lu ON lu.id = lm.user_id
                   WHERE lm.org_id = i.org_id AND lower(lu.email) = lower(i.email)
                     AND lm.removed_at IS NULL AND lm.status <> 'active')
              ORDER BY i.created_at DESC, i.id DESC"
        )))
        .bind(email)
        .fetch_all(&mut *c)
        .await
        .map_err(|e| fail_sql("lời mời theo email", e))?;
        Ok(rows
            .into_iter()
            .map(|(id, org_id, org_name, role, expires_at, inviter)| {
                json!({
                    "id": id,
                    "org_id": org_id,
                    "org_name": org_name,
                    "role_name": parse_invite_role(&role).unwrap_or(OrgRole::Member).label(),
                    "invited_by_name": inviter,
                    "expires_at": iso(expires_at),
                })
            })
            .collect())
    }

    /// Nhận lời mời theo id cho người dùng ĐÃ đăng nhập (màn «Chưa có công ty»): lời mời phải gửi đúng email tài khoản và còn
    /// hiệu lực. Cùng đường nhận như token/mã (`accept_tx`: chỗ của gói, một lần dùng), xong thì cấp token công ty như đăng nhập.
    pub async fn accept_pending_invitation(&self, user_id: i32, invitation_id: i32, ip: Option<&str>) -> Res<Value> {
        let Some(mine) = self.account_email(user_id).await? else {
            return Err(gone());
        };
        let mine = Self::norm_email(&mine);
        let org: Option<i64> = {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            sqlx::query_scalar("SELECT org_id FROM org_invitations WHERE id = $1 AND lower(email) = $2")
                .bind(invitation_id)
                .bind(&mine)
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| fail_sql("lời mời", e))?
        };
        let Some(org) = org else { return Err(gone()) };
        // Đang bị quản trị công ty đó khoá: lời mời không phải đường mở khoá.
        let locked: bool = {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL AND status <> 'active')",
            )
            .bind(org)
            .bind(user_id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| fail_sql("thành viên", e))?
        };
        if locked {
            return Err(HttpError::forbidden(
                "Bạn đang bị quản trị công ty này tạm khoá. Hãy nhờ họ mở khoá thay vì nhận lời mời.",
            )
            .into());
        }
        let Some(company) = self
            .platform
            .active_company(org)
            .await
            .map_err(|e| internal("tổ chức của lời mời", e))?
        else {
            return Err(gone());
        };
        let inv: Option<InvRow> = {
            let mut c = self.conn(company).await?;
            sqlx::query_as(AssertSqlSafe(format!(
                "SELECT {INV_COLS} FROM org_invitations i WHERE i.id = $1 AND lower(i.email) = $2 AND {USABLE_INVITATION_SQL}"
            )))
            .bind(invitation_id)
            .bind(&mine)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| fail_sql("lời mời", e))?
        };
        let Some(inv) = inv else { return Err(gone()) };
        let uid = self.accept_tx(company, &inv, Some(user_id), "", "", None).await?;
        let user = self
            .find_by_id(company, uid)
            .await?
            .ok_or_else(|| HttpError::nest(500, Some("Chưa nhận được lời mời, vui lòng thử lại".into())))?;
        self.complete_login(company, user, ip, "invite_session").await
    }

    async fn accept_tx(
        &self,
        company: CompanyRef,
        inv: &InvRow,
        existing: Option<i32>,
        full_name: &str,
        password_hash: &str,
        challenge: Option<i32>,
    ) -> Res<i32> {
        let mut tx = self.tenant_tx(company).await?;
        // Khoá advisory của tổ chức là câu ĐẦU của giao dịch: cùng thứ tự với tạo/huỷ/gửi lại nên không khoá chéo nhau.
        lock_user_slots(&mut tx, company)
            .await
            .map_err(|e| fail_sql("khoá chỗ", e))?;
        if let Some(id) = challenge
            && !Self::consume_challenge(&mut tx, id).await?
        {
            return Err(HttpError::bad_request("Mã không đúng hoặc đã hết hạn. Hãy gửi lại mã mới.").into());
        }
        // Người mời vẫn phải là quản trị đang hoạt động (đọc trên chính giao dịch này).
        let usable: bool = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT EXISTS (SELECT 1 FROM org_invitations i WHERE i.id = $1 AND {USABLE_INVITATION_SQL})"
        )))
        .bind(inv.id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| fail_sql("lời mời", e))?;
        if !usable {
            return Err(gone());
        }
        let now = db_now(&mut tx).await?;
        // Giành lời mời (một lần; từ đây không còn tính là lời mời đang chờ). Lùi cả giao dịch nếu bước sau lỗi: link còn dùng được.
        let claimed = sqlx::query(
            "UPDATE org_invitations SET accepted_at = $2 WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2",
        )
        .bind(inv.id)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|e| fail_sql("giành lời mời", e))?
        .rows_affected();
        if claimed != 1 {
            return Err(gone());
        }
        let role = inv.role();
        let user_id = match existing {
            Some(uid) => {
                let current: Option<(String, Option<DateTime<Utc>>, String)> = sqlx::query_as(
                    "SELECT role, removed_at, status FROM org_members WHERE org_id = trinity_org_id() AND user_id = $1",
                )
                .bind(uid)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| fail_sql("thành viên", e))?;
                // Người đang bị khoá không tự mở khoá bằng lời mời cũ: quản trị phải mở khoá.
                if matches!(&current, Some((_, None, st)) if st != "active") {
                    return Err(conflict(LOCKED_MEMBER_MESSAGE));
                }
                // Đang bị quản trị khoá ở tổ chức này: mọi đường nhận lời mời (token, mã, id, Google) đều không được mở khoá.
                if matches!(&current, Some((_, None, st)) if st != "active") {
                    return Err(HttpError::forbidden(
                        "Bạn đang bị quản trị công ty này tạm khoá. Hãy nhờ họ mở khoá thay vì nhận lời mời.",
                    )
                    .into());
                }
                let already_active = matches!(&current, Some((_, None, st)) if st == "active");
                if !already_active {
                    assert_user_slot_available(&mut tx, company).await?;
                }
                // Thêm (hoặc kích hoạt lại) tư cách thành viên; vai trò theo lời mời, không hạ chủ sở hữu.
                sqlx::query(
                    "INSERT INTO org_members (org_id, user_id, role, joined_at, last_used_at)
                     VALUES (trinity_org_id(), $1, $2, now(), now())
                     ON CONFLICT (org_id, user_id) DO UPDATE SET
                       role = CASE WHEN org_members.role = 'owner' THEN 'owner'
                                   WHEN org_members.removed_at IS NULL AND org_members.status = 'active'
                                        AND org_members.role = 'admin' THEN 'admin'
                                   ELSE EXCLUDED.role END,
                       joined_at = CASE WHEN org_members.removed_at IS NOT NULL THEN now() ELSE org_members.joined_at END,
                       removed_at = NULL, status = 'active', last_used_at = now()",
                )
                .bind(uid)
                .bind(role.as_str())
                .execute(&mut *tx)
                .await
                .map_err(|e| fail_sql("thêm thành viên", e))?;
                uid
            }
            None => {
                assert_user_slot_available(&mut tx, company).await?;
                let name = full_name.trim();
                let name = if name.is_empty() {
                    inv.email.split('@').next().unwrap_or("Thành viên").to_owned()
                } else {
                    name.to_owned()
                };
                // Tạo trên kết nối của tổ chức: trigger thêm tư cách thành viên `member`; vai trò theo lời mời ngay sau.
                let uid: i32 = sqlx::query_scalar(
                    "INSERT INTO users (email, full_name, password_hash, password_updated_at, status, updated_at)
                     VALUES ($1, $2, $3, $4, 'active', now()) RETURNING id",
                )
                .bind(Self::norm_email(&inv.email))
                .bind(name)
                .bind(password_hash)
                .bind((!password_hash.is_empty()).then_some(now))
                .fetch_one(&mut *tx)
                .await
                .map_err(|e| fail_sql("tạo người dùng", e))?;
                sqlx::query(
                    "UPDATE org_members SET role = $2, last_used_at = now()
                      WHERE org_id = trinity_org_id() AND user_id = $1 AND role <> 'owner'",
                )
                .bind(uid)
                .bind(role.as_str())
                .execute(&mut *tx)
                .await
                .map_err(|e| fail_sql("vai trò tổ chức", e))?;
                uid
            }
        };
        sqlx::query("UPDATE org_invitations SET accepted_user_id = $2 WHERE id = $1")
            .bind(inv.id)
            .bind(user_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| fail_sql("ghi người nhận", e))?;
        sqlx::query(
            "INSERT INTO rbac_audit_log (actor_id, action, target_type, target_id, before, after)
             VALUES ($1, 'member.join', 'user', $1, NULL, $2)",
        )
        .bind(user_id)
        .bind(json!({ "role": role.as_str(), "invitation_id": inv.id, "invited_by": inv.created_by }))
        .execute(&mut *tx)
        .await
        .map_err(|e| fail_sql("nhật ký thành viên", e))?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        // Người dùng mới (nhận lời mời qua mật khẩu/mã/Google): ghi dòng gói Free; idempotent, không đè gói có sẵn. Lỗi chỉ ghi log
        // (sau mốc `plan_rollout`, người không có dòng vẫn là Free).
        let r = async {
            let mut p = self.db.platform().acquire().await.map_err(|e| e.to_string())?;
            trinity_db::plans::ensure_free(&mut p, &inv.email)
                .await
                .map_err(|e| e.to_string())
        }
        .await;
        if let Err(e) = r {
            tracing::warn!("[invitation] ghi gói Free lỗi: {e}");
        }
        Ok(user_id)
    }

    /// `POST /auth/register`: đăng ký tự phục vụ. Tổ chức mới có đúng một người dùng là chủ sở hữu, rồi trả phản hồi token như
    /// đăng nhập, ký trong tổ chức mới.
    pub async fn register(
        &self,
        company_name: &str,
        email: &str,
        password_in: &str,
        full_name: &str,
        ip: Option<&str>,
        ip_trusted: bool,
    ) -> Res<Value> {
        if !self.signup_enabled() {
            return Err(HttpError::not_found("Bản cài đặt này không mở đăng ký").into());
        }
        let norm = Self::norm_email(email);
        let keys: Vec<String> = if ip_trusted {
            vec![format!("register:{}", ip.unwrap_or("unknown"))]
        } else {
            vec![
                format!("register-untrusted:{norm}"),
                "register-untrusted-all".to_owned(),
            ]
        };
        if keys.iter().any(|k| self.enforce_rate_limit(k).is_some()) {
            return Err(HttpError::new(429, "Quá nhiều lần đăng ký, vui lòng thử lại sau").into());
        }
        let record = |this: &Self| {
            let now = Self::now();
            let mut l = this.limiter();
            for k in &keys {
                l.record_attempt(k, now);
            }
        };
        if ip_trusted {
            record(self);
        }
        let input = ProvisionInput {
            company_name: company_name.to_owned(),
            admin_email: norm.clone(),
            admin_password: password_in.to_owned(),
            admin_name: full_name.to_owned(),
        };
        let result = match provision_company(&self.db, &self.platform, &input).await {
            Ok(r) => r,
            Err(e) => {
                if !ip_trusted {
                    record(self);
                }
                return Err(match e {
                    ProvisionError::EmailTaken => HttpError::new(409, "Email này đã được dùng — hãy đăng nhập").into(),
                    other => {
                        tracing::error!("register failed: {other}");
                        HttpError::nest(500, Some("Chưa tạo được tổ chức, vui lòng thử lại".into())).into()
                    }
                });
            }
        };
        let company = result.company;
        let user = self.find_by_email(company, &norm).await?.ok_or_else(|| {
            AuthFail::from(HttpError::nest(
                500,
                Some("Chưa tạo được tổ chức, vui lòng thử lại".into()),
            ))
        })?;
        self.log_login(company, Some(user.id), &norm, true, ip, LoginReason::Ok)
            .await;
        self.token_response(company, &user, None, uuid::Uuid::new_v4().to_string())
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_va_hash() {
        assert_eq!(
            hash_invite_token("a"),
            "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"
        );
        let t = new_invite_token().unwrap();
        assert!(t.len() == 43 && !t.contains('.'));
        assert_ne!(t, new_invite_token().unwrap());
    }

    #[test]
    fn trang_thai_loi_moi() {
        let now = Utc::now();
        let future = now + TimeDelta::days(1);
        let past = now - TimeDelta::days(1);
        assert_eq!(invitation_status(None, None, future, now), InvitationStatus::Pending);
        assert_eq!(invitation_status(None, None, past, now), InvitationStatus::Expired);
        assert_eq!(
            invitation_status(None, Some(past), future, now),
            InvitationStatus::Revoked
        );
        assert_eq!(
            invitation_status(Some(past), Some(past), future, now),
            InvitationStatus::Accepted
        );
    }

    #[test]
    fn vai_tro_moi_duoc() {
        assert_eq!(parse_invite_role("admin"), Some(OrgRole::Admin));
        assert_eq!(parse_invite_role(" member "), Some(OrgRole::Member));
        assert_eq!(parse_invite_role("owner"), None);
        assert_eq!(role_from_legacy_id(1), Some(OrgRole::Admin));
        assert_eq!(role_from_legacy_id(2), Some(OrgRole::Member));
        assert_eq!(role_from_legacy_id(3), None);
    }

    #[test]
    fn email_co_ban() {
        assert!(basic_email_ok("a@b.vn"));
        assert!(!basic_email_ok("a@b") && !basic_email_ok("@b.vn") && !basic_email_ok("a b@c.vn"));
    }
}
