//! Module auth (M01, docs/rust/PLAN.md mục 4.6): đăng nhập, làm mới, đăng xuất, hồ sơ, đổi mật khẩu, avatar, cấu hình
//! kiểm Wi-Fi văn phòng và một phiên/tài khoản. Chuyển từ `services/auth/src/auth/auth.service.ts` (bản TS là chuẩn
//! hành vi: câu lỗi, thứ tự kiểm, khoá giới hạn tốc độ, fail-open của Wi-Fi).
//!
//! Đây là lớp logic + DB. Nối route (K14), xác thực DTO ở lớp route, quyền (`Can`) và đọc IP khách (`ClientIp`) làm ở
//! router; hàm ở đây nhận IP đã xác định: `ip_address` là khoá giới hạn tốc độ/nhật ký (IP khách, hoặc IP peer khi không
//! tin được) và `ip_trusted` cho biết có được so với IP văn phòng không.
//!
//! Vai trò trong tổ chức (`org_members.role`) đọc cùng dòng người dùng ([`UserRow`]); `/auth/me` trả tổ chức hiện tại kèm vai
//! trò và danh sách tổ chức của người dùng (mô hình Claude Team, PR C).

pub mod dto;
pub mod google;
mod invitations;
pub mod login;
pub mod no_org;
pub mod org;
mod rate_limit;
pub mod routes;
pub mod turnstile;

use std::sync::{Arc, Mutex};

use serde_json::{Map, Value, json};
use sqlx::types::chrono::{DateTime, Utc};
use trinity_auth::OrgRole;
use trinity_auth::jwt::{self, Claims};
use trinity_auth::security::now_ms;
use trinity_auth::{Security, password};
use trinity_db::platform::Platform;
use trinity_db::{CompanyRef, Db};
use trinity_kernel::error::HttpError;
use trinity_storage::{LocalUploadsStore, UPLOADS_URL_PREFIX, uploads_rel_path_from_url};

pub use invitations::{
    Actor, INVITATION_GONE_MESSAGE, INVITE_TTL_DAYS, InvitationStatus, InviteProof, LEGACY_ADMIN_ROLE_ID,
    LEGACY_MEMBER_ROLE_ID, MAX_EMAILS_PER_INVITE, USABLE_INVITATION_SQL, USER_SLOT_LOCK, assert_user_slot_available,
    hash_invite_token, invitable_roles, invitation_status, invite_path, lock_user_slots, new_invite_token,
    parse_invite_role, revoke_pending_invitations_by, revoke_pending_invitations_for_email, role_from_legacy_id,
    user_limit_message,
};
pub use login::{LoginOptions, LoginState, has_usable_password, mask_email, safe_next};
pub use rate_limit::{RateLimiter, untrusted_delay_ms};
pub use routes::{AuthCtx, api_router, login_specs, org_specs, specs};
const SINGLE_SESSION_KEY: &str = "single_session_enabled";
/// Băm bcrypt cost 10 của một chuỗi bỏ đi, chỉ để `verify` tốn thời gian như thật khi email không tồn tại.
const DUMMY_HASH: &str = "$2b$10$O0xObAkclwADUt.dHEZ00eCbkdekqwI5MRIF7q9nhNwS8i46abtp2";
const MAX_AVATAR_BYTES: usize = 5 * 1024 * 1024;

/// Cấu hình đọc từ môi trường.
#[derive(Debug, Clone)]
pub struct AuthConfig {
    pub jwt_secret: String,
    /// `SIGNUP_ENABLED=true`: tự đăng ký tạo tổ chức mới. Mặc định tắt (mọi bản cài giờ là nhiều tổ chức, bản tự cài không mở
    /// đăng ký công khai trừ khi chủ bật).
    pub signup_env_on: bool,
    /// `SINGLE_SESSION_ENABLED=true`.
    pub single_session_env: bool,
}

impl AuthConfig {
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Option<Self> {
        Some(Self {
            jwt_secret: get("JWT_SECRET").filter(|s| !s.is_empty())?,
            signup_env_on: get("SIGNUP_ENABLED").as_deref() == Some("true"),
            single_session_env: get("SINGLE_SESSION_ENABLED").as_deref() == Some("true"),
        })
    }
}

/// Nội dung lỗi trả ra ngoài: `HttpError` (câu nguyên văn bản TS) và `retry_after` cho 429.
#[derive(Debug, Clone, PartialEq)]
pub struct AuthFailBody {
    pub error: HttpError,
    pub retry_after: Option<u64>,
}

/// Lỗi của module (đóng hộp để `Result` nhỏ).
#[derive(Debug, Clone, PartialEq)]
pub struct AuthFail(pub Box<AuthFailBody>);

impl AuthFail {
    fn http(e: HttpError) -> Self {
        Self(Box::new(AuthFailBody {
            error: e,
            retry_after: None,
        }))
    }

    pub fn error(&self) -> &HttpError {
        &self.0.error
    }

    pub fn retry_after(&self) -> Option<u64> {
        self.0.retry_after
    }
}

impl From<HttpError> for AuthFail {
    fn from(e: HttpError) -> Self {
        Self::http(e)
    }
}

fn internal(what: &str, e: impl std::fmt::Display) -> AuthFail {
    tracing::error!("[auth] {what}: {e}");
    AuthFail::http(HttpError::nest(500, None))
}

fn unauthorized(msg: &str) -> AuthFail {
    HttpError::unauthorized(msg).into()
}

type Res<T> = Result<T, AuthFail>;

#[derive(Debug, sqlx::FromRow)]
struct UserRow {
    id: i32,
    email: String,
    password_hash: String,
    full_name: String,
    avatar_url: Option<String>,
    /// `active`: thành viên đang hoạt động; `locked`: quản trị đã khoá; `removed`: không còn là thành viên (đã rời / bị xoá
    /// khỏi tổ chức, hoặc chưa từng có dòng thành viên).
    status: String,
    tokens_valid_after: Option<DateTime<Utc>>,
    team_name: Option<String>,
    /// Vai trò trong tổ chức của kết nối (`None` = không phải thành viên).
    role: Option<String>,
}

impl UserRow {
    fn org_role(&self) -> Option<OrgRole> {
        self.role.as_deref().and_then(OrgRole::parse)
    }
}

const USER_SELECT: &str = "SELECT u.id, u.email, u.password_hash, u.full_name, u.avatar_url, \
     CASE WHEN m.user_id IS NULL OR m.removed_at IS NOT NULL THEN 'removed' \
          WHEN m.status = 'active' THEN 'active' ELSE 'locked' END AS status, \
     u.tokens_valid_after, t.name AS team_name, m.role \
     FROM users u LEFT JOIN org_members m ON m.user_id = u.id AND m.org_id = trinity_org_id() \
     LEFT JOIN teams t ON t.id = m.team_id";

/// Trường của PATCH: không gửi (giữ), gửi `null` (xoá), gửi giá trị (đặt).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Patch<T> {
    Keep,
    Clear,
    Set(T),
}

/// Tệp ảnh người dùng tải lên.
#[derive(Debug, Clone)]
pub struct Upload {
    pub bytes: Vec<u8>,
    pub content_type: String,
}

/// Lý do ghi vào `audit_logs` cho một lượt đăng nhập.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginReason {
    Ok,
    EmailNotFound,
    BadPassword,
    AccountLocked,
    /// Mật khẩu/mã đúng nhưng người dùng không còn là thành viên tổ chức nào (đã rời hoặc bị xoá).
    NotMember,
    RateLimited,
    OwnerMismatch,
    RoleNotAllowed,
    /// Mã email sai / không còn lượt mã nào dùng được.
    BadCode,
    /// Mã/link đã hết hạn hoặc đã dùng.
    CodeExpired,
    /// Lượt mã đã nhập sai quá 5 lần.
    TooManyAttempts,
    /// Danh tính ngoài (Google) không khớp tài khoản nào.
    NoAccount,
    /// Bản cài đặt đã tắt đăng nhập bằng mật khẩu.
    PasswordDisabled,
    /// Tài khoản đã liên kết một danh tính ngoài KHÁC (vd Google khác) với danh tính đang đăng nhập.
    IdentityConflict,
}

impl LoginReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::EmailNotFound => "email_not_found",
            Self::BadPassword => "bad_password",
            Self::AccountLocked => "account_locked",
            Self::NotMember => "not_member",
            Self::RateLimited => "rate_limited",
            Self::OwnerMismatch => "owner_mismatch",
            Self::RoleNotAllowed => "role_not_allowed",
            Self::BadCode => "bad_code",
            Self::CodeExpired => "code_expired",
            Self::TooManyAttempts => "too_many_attempts",
            Self::NoAccount => "no_account",
            Self::PasswordDisabled => "password_disabled",
            Self::IdentityConflict => "identity_conflict",
        }
    }
}

const MSG_LOCKED: &str = "Tài khoản đã bị khoá";
const MSG_NOT_IN_THIS_ORG: &str = "Tài khoản này không thuộc tổ chức của khoá API";
const MSG_NOT_MEMBER: &str = "Bạn không còn là thành viên công ty nào. Nhờ quản trị công ty mời lại.";

pub struct AuthService {
    db: Db,
    platform: Platform,
    security: Arc<Security>,
    uploads: LocalUploadsStore,
    cfg: AuthConfig,
    limiter: Mutex<RateLimiter>,
    /// Đăng nhập không mật khẩu (#675): tuỳ chọn + trạng thái RAM (giới hạn, lượt Google, vé).
    login: LoginState,
}

impl AuthService {
    pub fn new(
        db: Db,
        platform: Platform,
        security: Arc<Security>,
        uploads: LocalUploadsStore,
        cfg: AuthConfig,
    ) -> Self {
        Self {
            db,
            platform,
            security,
            uploads,
            cfg,
            limiter: Mutex::new(RateLimiter::default()),
            login: LoginState::default(),
        }
    }

    fn limiter(&self) -> std::sync::MutexGuard<'_, RateLimiter> {
        self.limiter.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn now() -> u64 {
        u64::try_from(now_ms()).unwrap_or(0)
    }

    pub fn signup_enabled(&self) -> bool {
        self.cfg.signup_env_on
    }

    async fn conn(&self, company: CompanyRef) -> Res<trinity_db::TenantConn> {
        let t = self.db.tenant(company).await.map_err(|e| internal("tenant", e))?;
        t.acquire().await.map_err(|e| internal("acquire", e))
    }

    // ---------------------------------------------------------------- người dùng

    async fn find_by_email(&self, company: CompanyRef, email: &str) -> Res<Option<UserRow>> {
        let mut c = self.conn(company).await?;
        // So khớp không phân biệt hoa/thường; trùng thì luôn lấy tài khoản tạo trước (id nhỏ nhất).
        sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "{USER_SELECT} WHERE lower(u.email) = lower($1) ORDER BY u.id ASC LIMIT 1"
        )))
        .bind(email)
        .fetch_optional(&mut *c)
        .await
        .map_err(|e| internal("tìm theo email", e))
    }

    /// Tìm người dùng để ĐĂNG NHẬP: trong công ty đang xét, không thấy thì tìm trong bảng toàn cục. Người không còn là thành
    /// viên công ty nào không hiện qua kết nối công ty (RLS chỉ cho thấy thành viên) nhưng vẫn đăng nhập được vào trạng thái
    /// «chưa có công ty»: dòng trả về có `status = 'removed'`, không vai trò.
    async fn find_for_login(&self, company: CompanyRef, email: &str) -> Res<Option<UserRow>> {
        if let Some(u) = self.find_by_email(company, email).await? {
            return Ok(Some(u));
        }
        let Some(id) = self
            .platform
            .user_id_by_email(email)
            .await
            .map_err(|e| internal("tìm theo email", e))?
        else {
            return Ok(None);
        };
        self.find_global_by_id(id).await
    }

    /// Như [`Self::find_for_login`] nhưng theo id.
    async fn find_for_login_by_id(&self, company: CompanyRef, id: i32) -> Res<Option<UserRow>> {
        if let Some(u) = self.find_by_id(company, id).await? {
            return Ok(Some(u));
        }
        self.find_global_by_id(id).await
    }

    /// Người dùng theo id qua kết nối nền tảng (thấy mọi tài khoản), không gắn công ty: `status = 'removed'`, không vai trò.
    async fn find_global_by_id(&self, id: i32) -> Res<Option<UserRow>> {
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        sqlx::query_as(
            "SELECT u.id, u.email, u.password_hash, u.full_name, u.avatar_url, 'removed' AS status, \
             u.tokens_valid_after, NULL::text AS team_name, NULL::text AS role FROM users u WHERE u.id = $1",
        )
        .bind(id)
        .fetch_optional(&mut *c)
        .await
        .map_err(|e| internal("tìm theo id", e))
    }

    async fn find_by_id(&self, company: CompanyRef, id: i32) -> Res<Option<UserRow>> {
        let mut c = self.conn(company).await?;
        sqlx::query_as(sqlx::AssertSqlSafe(format!("{USER_SELECT} WHERE u.id = $1")))
            .bind(id)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| internal("tìm theo id", e))
    }

    async fn company_info(&self, company: CompanyRef) -> Res<Value> {
        let row = self
            .platform
            .company(company.id())
            .await
            .map_err(|e| internal("công ty", e))?;
        Ok(json!({
            "id": company.id(),
            "name": row.map(|r| r.name).unwrap_or_default(),
            // Luôn nhiều tổ chức (bảng chung); giữ khoá cho web cũ.
            "multi_tenant": true,
        }))
    }

    /// Các tổ chức người dùng đang là thành viên (dùng gần nhất trước), kèm vai trò.
    pub async fn orgs_of(&self, user_id: i32) -> Res<Vec<Value>> {
        let list = self
            .platform
            .memberships(user_id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?;
        Ok(list
            .into_iter()
            .map(|m| {
                let role = OrgRole::parse(&m.role).unwrap_or(OrgRole::Member);
                json!({
                    "id": m.org.id(),
                    "name": m.org_name,
                    "role": role.as_str(),
                    "role_name": role.label(),
                    "last_used_at": m.last_used_at.map(|t| t.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()),
                })
            })
            .collect())
    }

    /// Hình dạng chung của `/auth/me` và phản hồi đăng nhập/làm mới: người dùng, tổ chức hiện tại kèm vai trò, danh sách tổ
    /// chức của tôi, cờ `isAdmin`/`isOwner`. Không còn danh sách quyền (bỏ ma trận quyền).
    async fn me_value(&self, company: CompanyRef, user: &UserRow) -> Res<Value> {
        let role = user.org_role().unwrap_or(OrgRole::Member);
        let info = self.company_info(company).await?;
        Ok(json!({
            "company": info,
            "org": { "id": company.id(), "name": info["name"], "role": role.as_str(), "role_name": role.label() },
            "orgs": self.orgs_of(user.id).await?,
            "user": {
                "id": user.id,
                "email": user.email,
                "full_name": user.full_name,
                "avatar_url": user.avatar_url,
            },
            "role": role.as_str(),
            "isAdmin": role.is_admin(),
            "isOwner": role.is_owner(),
        }))
    }

    /// `GET /auth/me`.
    pub async fn get_me(&self, company: CompanyRef, user_id: i32) -> Res<Value> {
        let user = self
            .find_by_id(company, user_id)
            .await?
            .ok_or_else(|| HttpError::not_found("Không tìm thấy người dùng"))?;
        self.me_value(company, &user).await
    }

    async fn token_response(
        &self,
        company: CompanyRef,
        user: &UserRow,
        sid: Option<String>,
        session_id: String,
    ) -> Res<Value> {
        let cid = Some(i64::from(company.id()));
        // Tổ chức vừa vào thành mặc định của lần đăng nhập sau; lỗi không chặn đăng nhập.
        if let Err(e) = self.platform.touch_membership(company, user.id).await {
            tracing::warn!("không ghi được lần dùng tổ chức {}: {e}", company.id());
        }
        let now = Self::now() / 1000;
        let access = Claims::access(i64::from(user.id), &user.email, sid.clone(), cid, now);
        let refresh = Claims::refresh(i64::from(user.id), sid, cid, Some(session_id), now);
        let sign = |c: &Claims| jwt::sign(c, &self.cfg.jwt_secret).map_err(|e| internal("ký token", e));
        let mut out = Map::new();
        out.insert("access_token".to_owned(), Value::String(sign(&access)?));
        out.insert("refresh_token".to_owned(), Value::String(sign(&refresh)?));
        if let Value::Object(me) = self.me_value(company, user).await? {
            out.extend(me);
        }
        Ok(Value::Object(out))
    }

    // ---------------------------------------------------------------- nhật ký

    async fn log_login(
        &self,
        company: CompanyRef,
        user_id: Option<i32>,
        email: &str,
        success: bool,
        ip: Option<&str>,
        reason: LoginReason,
    ) {
        self.log_login_via(company, user_id, email, success, ip, reason, "password")
            .await;
    }

    /// Nhật ký đăng nhập kèm phương thức: `password`, `email_code`, `email_link`, `google`.
    #[allow(clippy::too_many_arguments)]
    async fn log_login_via(
        &self,
        company: CompanyRef,
        user_id: Option<i32>,
        email: &str,
        success: bool,
        ip: Option<&str>,
        reason: LoginReason,
        method: &str,
    ) {
        // Lỗi ghi nhật ký chỉ ghi log, không làm hỏng đăng nhập/đăng ký đã xong (như `log_password_change`).
        let res = async {
            let mut c = self.conn(company).await?;
            sqlx::query(
                "INSERT INTO audit_logs (user_id, action, resource, ip_address, metadata) \
                 VALUES ($1, 'login', 'auth', $2, $3)",
            )
            .bind(user_id)
            .bind(ip)
            .bind(json!({ "email": email, "success": success, "reason": reason.as_str(), "method": method }))
            .execute(&mut *c)
            .await
            .map_err(|e| internal("nhật ký đăng nhập", e))?;
            Ok::<(), AuthFail>(())
        }
        .await;
        if res.is_err() {
            tracing::error!("[auth] không ghi được nhật ký đăng nhập [reason={}]", reason.as_str());
        }
    }

    /// Lỗi ghi nhật ký đổi mật khẩu chỉ ghi log, không làm hỏng việc đổi (như bản TS).
    async fn log_password_change(&self, company: CompanyRef, user: i32, method: &str, ip: Option<&str>) {
        let res = async {
            let mut c = self.conn(company).await?;
            sqlx::query(
                "INSERT INTO audit_logs (user_id, action, resource, resource_id, ip_address, metadata) \
                 VALUES ($1, 'password_change', 'users', $1, $2, $3)",
            )
            .bind(user)
            .bind(ip)
            .bind(json!({ "method": method, "actor_role": null, "target_user_id": user }))
            .execute(&mut *c)
            .await
            .map_err(|e| internal("nhật ký đổi mật khẩu", e))?;
            Ok::<(), AuthFail>(())
        }
        .await;
        if res.is_err() {
            tracing::error!("[auth] không ghi được nhật ký đổi mật khẩu [method={method} target={user}]");
        }
    }

    // ---------------------------------------------------------------- cấu hình (settings)

    async fn setting_on(&self, company: CompanyRef, key: &str) -> bool {
        let res = async {
            let mut c = self.conn(company).await?;
            sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = $1")
                .bind(key)
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| internal("settings", e))
        }
        .await;
        // Lỗi đọc DB: coi là TẮT (không chặn đăng nhập, không tự bật tính năng vì lỗi hạ tầng).
        matches!(res, Ok(Some(v)) if v == "true")
    }

    async fn set_setting(&self, company: CompanyRef, key: &str, on: bool, user: i32, what: &str) -> Res<()> {
        let mut c = self.conn(company).await?;
        sqlx::query(
            "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now()) \
             ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()",
        )
        .bind(key)
        .bind(if on { "true" } else { "false" })
        .bind(user)
        .execute(&mut *c)
        .await
        .map_err(|e| {
            tracing::error!("[auth] {what} (user={user}): {e}");
            AuthFail::http(HttpError::nest(
                500,
                Some("Không cập nhật được cấu hình giới hạn 1 phiên đăng nhập".into()),
            ))
        })?;
        Ok(())
    }

    /// `GET /auth/settings/single-session`.
    pub async fn single_session_config(&self, company: CompanyRef) -> Value {
        json!({ "enabled": self.setting_on(company, SINGLE_SESSION_KEY).await, "envForced": self.cfg.single_session_env })
    }

    /// `PATCH /auth/settings/single-session`.
    pub async fn update_single_session_config(&self, company: CompanyRef, enabled: bool, user: i32) -> Res<Value> {
        self.set_setting(company, SINGLE_SESSION_KEY, enabled, user, "updateSingleSessionConfig")
            .await?;
        Ok(json!({ "enabled": enabled }))
    }

    async fn single_session_active(&self, company: CompanyRef) -> bool {
        self.cfg.single_session_env || self.setting_on(company, SINGLE_SESSION_KEY).await
    }

    // ---------------------------------------------------------------- đăng nhập

    fn norm_email(email: &str) -> String {
        email.trim().to_lowercase()
    }

    /// Tổ chức đăng nhập theo email: tổ chức dùng gần nhất của người dùng (một người thuộc được nhiều tổ chức); email lạ
    /// hoặc không còn tổ chức hoạt động nào ở lại tổ chức 1 (không câu trả lời riêng để không dò được email).
    async fn company_of_email(&self, email: &str) -> Res<CompanyRef> {
        let id = self
            .platform
            .company_for_email(email)
            .await
            .map_err(|e| internal("công ty theo email", e))?;
        let Some(id) = id else { return Ok(CompanyRef::DEFAULT) };
        Ok(self
            .platform
            .active_company(i64::from(id))
            .await
            .map_err(|e| internal("công ty", e))?
            .unwrap_or(CompanyRef::DEFAULT))
    }

    /// Lý do + câu trả về khi người dùng KHÔNG `active` trong tổ chức đang xét (gọi sau khi mật khẩu/mã đã đúng).
    /// Quản trị khoá ⇒ "bị khoá". Đã rời/bị xoá ⇒ "không còn là thành viên", trừ khi họ vẫn bị khoá ở một tổ chức khác
    /// (khi đó người dùng thấy đúng tình trạng thật: tài khoản đang bị khoá).
    async fn inactive_denial(&self, user: &UserRow) -> Res<(LoginReason, &'static str)> {
        if user.status != "removed" {
            return Ok((LoginReason::AccountLocked, MSG_LOCKED));
        }
        let locked_elsewhere = self
            .platform
            .has_locked_membership(user.id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?;
        if locked_elsewhere {
            return Ok((LoginReason::AccountLocked, MSG_LOCKED));
        }
        // Tổ chức đang xét cố định (khoá API) mà người dùng vẫn hoạt động ở tổ chức khác: không nói "không còn công ty nào".
        let active_elsewhere = self
            .platform
            .default_org_for_user(user.id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?
            .is_some();
        Ok(if active_elsewhere {
            (LoginReason::NotMember, MSG_NOT_IN_THIS_ORG)
        } else {
            (LoginReason::NotMember, MSG_NOT_MEMBER)
        })
    }

    fn enforce_rate_limit(&self, key: &str) -> Option<u64> {
        let now = Self::now();
        let mut l = self.limiter();
        l.is_rate_limited(key, now).then(|| l.retry_after_seconds(key, now))
    }

    async fn rate_limited(&self, company: CompanyRef, email: &str, ip: Option<&str>, retry: u64) -> AuthFail {
        self.log_login(company, None, email, false, ip, LoginReason::RateLimited)
            .await;
        AuthFail(Box::new(AuthFailBody {
            error: HttpError::new(429, "Quá nhiều lần thử, vui lòng thử lại sau"),
            retry_after: Some(retry),
        }))
    }

    /// `POST /auth/login`.
    pub async fn login(&self, email: &str, password_in: &str, ip: Option<&str>, ip_trusted: bool) -> Res<Value> {
        let norm = Self::norm_email(email);
        let ip_s = ip.unwrap_or("unknown");
        let key = if ip_trusted {
            format!("login:{ip_s}:{norm}")
        } else {
            format!("login-untrusted:{ip_s}")
        };
        let slow = (!ip_trusted).then(|| format!("login-untrusted-email:{norm}"));
        let company = self.company_of_email(email).await?;
        if !self.login.opts.password_login {
            self.log_login(company, None, email, false, ip, LoginReason::PasswordDisabled)
                .await;
            return Err(HttpError::forbidden(
                "Bản cài đặt này đã tắt đăng nhập bằng mật khẩu. Hãy đăng nhập bằng email hoặc Google.",
            )
            .into());
        }
        if let Some(retry) = self.enforce_rate_limit(&key) {
            return Err(self.rate_limited(company, email, ip, retry).await);
        }
        if let Some(slow) = &slow {
            if let Some(retry) = self.enforce_rate_limit(slow) {
                return Err(self.rate_limited(company, email, ip, retry).await);
            }
            let n = self.limiter().attempts(slow, Self::now());
            let delay = untrusted_delay_ms(n);
            if delay > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            }
        }
        let fail = |this: &Self| {
            let now = Self::now();
            let mut l = this.limiter();
            l.record_attempt(&key, now);
            if let Some(s) = &slow {
                l.record_attempt(s, now);
            }
        };
        let Some(user) = self.find_for_login(company, email).await? else {
            // Email lạ vẫn tốn một lần băm: thời gian trả lời không phân biệt được email có tài khoản hay không.
            password::verify(password_in.to_owned(), DUMMY_HASH.to_owned()).await;
            fail(self);
            self.log_login(company, None, email, false, ip, LoginReason::EmailNotFound)
                .await;
            return Err(unauthorized("Email hoặc mật khẩu không đúng"));
        };
        if !login::verify_password(password_in, &user.password_hash).await {
            fail(self);
            self.log_login(company, Some(user.id), email, false, ip, LoginReason::BadPassword)
                .await;
            return Err(unauthorized("Email hoặc mật khẩu không đúng"));
        }
        {
            let mut l = self.limiter();
            l.reset_attempts(&key);
            if let Some(s) = &slow {
                l.reset_attempts(s);
            }
        }
        if user.status != "active" {
            // Mật khẩu đúng nhưng không còn là thành viên đang hoạt động của công ty này: vào công ty khác còn hoạt động, hoặc
            // vào trạng thái «chưa có công ty» (không bao giờ bị kẹt ngoài).
            return self.complete_login(company, user, ip, "password").await;
        }
        self.log_login(company, Some(user.id), email, true, ip, LoginReason::Ok)
            .await;
        // Đăng nhập thành công gỡ chặn: vừa đăng xuất/đổi vai trò rồi đăng nhập lại phải vào được ngay.
        self.security.remove_user(company.id(), user.id).await;
        let sid = if self.single_session_active(company).await {
            Some(self.security.start_session(company.id(), user.id).await)
        } else {
            None
        };
        self.token_response(company, &user, sid, uuid::Uuid::new_v4().to_string())
            .await
    }

    /// `POST /public/auth/login` (`loginForThirdParty`): bên thứ ba đăng nhập user bằng email + mật khẩu, đã qua `ApiKeyGuard`
    /// (scope `auth:login`). `company` và `expected_owner` lấy từ khoá API đã xác thực: chỉ đăng nhập được dưới CHÍNH owner
    /// của khoá, owner không được là Quản trị và phải có `contacts.create`. Trả access token 15 phút, KHÔNG có refresh token.
    /// Giới hạn tốc độ luôn bật thật (khoá `public-login:…`), khác nhánh đăng nhập nội bộ.
    pub async fn login_third_party(
        &self,
        company: CompanyRef,
        email: &str,
        password_in: &str,
        ip: Option<&str>,
        expected_owner: i32,
        ip_trusted: bool,
    ) -> Res<Value> {
        let norm = Self::norm_email(email);
        let ip_s = ip.unwrap_or("unknown");
        let key = if ip_trusted {
            format!("public-login:{ip_s}:{norm}")
        } else {
            format!("public-login-untrusted:{ip_s}")
        };
        let slow = (!ip_trusted).then(|| format!("login-untrusted-email:{norm}"));
        if !self.login.opts.password_login {
            // `PASSWORD_LOGIN_ENABLED=false` tắt MỌI đường đăng nhập bằng mật khẩu, kể cả qua khoá API của bên thứ ba.
            self.log_login(company, None, email, false, ip, LoginReason::PasswordDisabled)
                .await;
            return Err(HttpError::forbidden(
                "Bản cài đặt này đã tắt đăng nhập bằng mật khẩu. Hãy đăng nhập bằng email hoặc Google.",
            )
            .into());
        }
        for k in std::iter::once(&key).chain(slow.as_ref()) {
            if let Some(retry) = self.enforce_rate_limit(k) {
                return Err(self.rate_limited(company, email, ip, retry).await);
            }
        }
        if let Some(slow) = &slow {
            let n = self.limiter().attempts(slow, Self::now());
            let delay = untrusted_delay_ms(n);
            if delay > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            }
        }
        let fail = |this: &Self| {
            let now = Self::now();
            let mut l = this.limiter();
            l.record_attempt(&key, now);
            if let Some(s) = &slow {
                l.record_attempt(s, now);
            }
        };
        let Some(user) = self.find_by_email(company, email).await? else {
            password::verify(password_in.to_owned(), DUMMY_HASH.to_owned()).await;
            fail(self);
            self.log_login(company, None, email, false, ip, LoginReason::EmailNotFound)
                .await;
            return Err(unauthorized("Email hoặc mật khẩu không đúng"));
        };
        if !login::verify_password(password_in, &user.password_hash).await {
            fail(self);
            self.log_login(company, Some(user.id), email, false, ip, LoginReason::BadPassword)
                .await;
            return Err(unauthorized("Email hoặc mật khẩu không đúng"));
        }
        if user.status != "active" {
            fail(self);
            let (reason, text) = self.inactive_denial(&user).await?;
            self.log_login(company, Some(user.id), email, false, ip, reason).await;
            return Err(unauthorized(text));
        }
        if user.id != expected_owner {
            // Khoá cấp cho owner X chỉ đăng nhập được dưới X: không dùng một khoá để lấy JWT của người khác.
            fail(self);
            self.log_login(company, Some(user.id), email, false, ip, LoginReason::OwnerMismatch)
                .await;
            return Err(unauthorized("Email không khớp với owner của API key"));
        }
        if user.org_role().is_none() {
            fail(self);
            self.log_login(company, Some(user.id), email, false, ip, LoginReason::RoleNotAllowed)
                .await;
            return Err(unauthorized("Tài khoản này không được phép đăng nhập qua public API"));
        }
        {
            let mut l = self.limiter();
            l.reset_attempts(&key);
            if let Some(s) = &slow {
                l.reset_attempts(s);
            }
        }
        self.log_login(company, Some(user.id), email, true, ip, LoginReason::Ok)
            .await;
        self.security.remove_user(company.id(), user.id).await;
        let cid = Some(i64::from(company.id()));
        let access = Claims::access(i64::from(user.id), &user.email, None, cid, Self::now() / 1000);
        let token = jwt::sign(&access, &self.cfg.jwt_secret).map_err(|e| internal("ký token", e))?;
        let team_id: Option<i32> = {
            let mut c = self.conn(company).await?;
            sqlx::query_scalar("SELECT team_id FROM org_users WHERE id = $1")
                .bind(user.id)
                .fetch_one(&mut *c)
                .await
                .map_err(|e| internal("team", e))?
        };
        let roles: Vec<&str> = user.org_role().map(OrgRole::label).into_iter().collect();
        Ok(json!({
            "access_token": token,
            "token_type": "Bearer",
            "expires_in": 15 * 60,
            "user": {
                "id": user.id,
                "email": user.email,
                "full_name": user.full_name,
                "roles": roles,
                "team_id": team_id,
                "team_name": user.team_name,
            },
        }))
    }

    // ---------------------------------------------------------------- làm mới, đăng xuất

    fn verify_refresh(&self, token: &str) -> Res<Claims> {
        let claims = jwt::verify(token, &self.cfg.jwt_secret)
            .map_err(|_| unauthorized("Refresh token không hợp lệ hoặc đã hết hạn"))?;
        if !claims.is_refresh() {
            return Err(unauthorized("Token không hợp lệ"));
        }
        Ok(claims)
    }

    /// `POST /auth/refresh`.
    pub async fn refresh(&self, refresh_token: &str) -> Res<Value> {
        if let Ok(c) = jwt::verify(refresh_token, &self.cfg.jwt_secret)
            && c.is_no_org_refresh()
        {
            return self.refresh_no_org(&c).await;
        }
        let claims = self.verify_refresh(refresh_token)?;
        let cid = claims.company_id();
        // Token quyết định tổ chức, bất kể gợi ý nào ở route công khai.
        let expired = || unauthorized("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại");
        let Some(company) = self
            .platform
            .active_company(cid)
            .await
            .map_err(|e| internal("công ty", e))?
        else {
            return self.refresh_after_org_gone(&claims, cid).await;
        };
        let user = i32::try_from(claims.sub).ok();
        let user = match user {
            Some(id) => self.find_by_id(company, id).await?,
            None => None,
        };
        let Some(user) = user else {
            return Err(unauthorized("Tài khoản không hợp lệ hoặc đã bị khoá"));
        };
        if user.status != "active" {
            // Đã rời / bị xoá / bị khoá khỏi công ty này: sang công ty khác còn hoạt động, hoặc «chưa có công ty» (không đăng xuất).
            return self.refresh_after_membership_lost(&claims, company, user).await;
        }
        if self.security.is_blacklisted(company.id(), user.id) {
            return Err(expired());
        }
        // Token cấp trước lần đổi/reset mật khẩu gần nhất thì mất hiệu lực.
        // So theo giây: token cấp ngay sau lần đổi (cùng giây, `iat` chỉ có độ phân giải giây) vẫn hợp lệ.
        if let Some(after) = user.tokens_valid_after
            && claims.iat.unwrap_or(0.0).floor() < after.timestamp() as f64
        {
            return Err(expired());
        }
        if let Some(jti) = &claims.jti {
            let mut c = self.conn(company).await?;
            let revoked: Option<String> =
                sqlx::query_scalar("SELECT session_id FROM revoked_sessions WHERE session_id = $1")
                    .bind(jti)
                    .fetch_optional(&mut *c)
                    .await
                    .map_err(|e| internal("phiên thu hồi", e))?;
            if revoked.is_some() {
                return Err(expired());
            }
        }
        if !self
            .security
            .is_current_session(company.id(), user.id, claims.sid.as_deref())
        {
            return Err(unauthorized(
                "Tài khoản vừa đăng nhập ở nơi khác, phiên này đã bị đăng xuất",
            ));
        }
        // Giữ nguyên `sid` của phiên: làm mới chỉ gia hạn token, không phải đăng nhập mới.
        let session = claims.jti.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        self.token_response(company, &user, claims.sid, session).await
    }

    /// Làm mới khi tổ chức của token không còn hoạt động (đã bị xoá): người dùng còn là thành viên hoạt động của tổ chức khác
    /// thì vào tổ chức dùng gần nhất của họ (phản hồi như đăng nhập, thêm `org_switched: true` để web nạp lại sạch cache);
    /// không còn tổ chức nào ⇒ phiên «chưa có công ty» (không đăng xuất). Chỉ áp cho tổ chức đã xoá; người bị xoá/khoá khỏi tổ chức
    /// VẪN hoạt động đi đường `refresh_after_membership_lost`. Phiên đã đăng xuất (blacklist theo tổ chức cũ) không dùng được.
    async fn refresh_after_org_gone(&self, claims: &Claims, old_org: i64) -> Res<Value> {
        let gone = || unauthorized("Công ty của tài khoản này không còn hoạt động");
        let Ok(user_id) = i32::try_from(claims.sub) else {
            return Err(gone());
        };
        let Some(next) = self
            .platform
            .default_org_for_user(user_id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?
        else {
            // Công ty cuối đã bị xoá: không đăng xuất, đưa sang «chưa có công ty» (phiên chưa bị đăng xuất, token chưa bị vô hiệu).
            if let Ok(old) = i32::try_from(old_org)
                && self.security.is_blacklisted(old, user_id)
            {
                return Err(gone());
            }
            let user = self.find_global_by_id(user_id).await?.ok_or_else(gone)?;
            if user
                .tokens_valid_after
                .is_some_and(|a| claims.iat.unwrap_or(0.0).floor() < a.timestamp() as f64)
            {
                return Err(gone());
            }
            return self.no_org_token_response(&user, None).await;
        };
        if let Ok(old) = i32::try_from(old_org)
            && self.security.is_blacklisted(old, user_id)
        {
            return Err(gone());
        }
        let user = self
            .find_by_id(next, user_id)
            .await?
            .filter(|u| u.status == "active")
            .ok_or_else(gone)?;
        if let Some(after) = user.tokens_valid_after
            && claims.iat.unwrap_or(0.0).floor() < after.timestamp() as f64
        {
            return Err(gone());
        }
        let mut v = self.complete_login(next, user, None, "org_fallback").await?;
        if let Some(o) = v.as_object_mut() {
            o.insert("org_switched".into(), Value::Bool(true));
        }
        Ok(v)
    }

    /// `POST /auth/logout`: thu hồi theo id phiên (mọi token đã xoay vòng của phiên cũng chết).
    pub async fn logout(&self, company: CompanyRef, user_id: i32, refresh_token: Option<&str>) -> Res<Value> {
        if let Some(token) = refresh_token
            && let Ok(claims) = self.verify_refresh(token)
            && claims.sub == i64::from(user_id)
            && let Some(jti) = &claims.jti
        {
            // Thiếu `exp` thì giữ tới hết hạn refresh mặc định (như TS), không để 1970 rồi bị dọn ngay.
            let exp = claims
                .exp
                .unwrap_or_else(|| (Self::now() / 1000 + jwt::REFRESH_TTL_SECS) as f64);
            let mut c = self.conn(company).await?;
            sqlx::query(
                "INSERT INTO revoked_sessions (session_id, user_id, expires_at) VALUES ($1, $2, to_timestamp($3)) \
                 ON CONFLICT (session_id) DO NOTHING",
            )
            .bind(jti)
            .bind(user_id)
            .bind(exp)
            .execute(&mut *c)
            .await
            .map_err(|e| internal("thu hồi phiên", e))?;
            sqlx::query("DELETE FROM revoked_sessions WHERE expires_at < now()")
                .execute(&mut *c)
                .await
                .map_err(|e| internal("dọn phiên thu hồi", e))?;
        }
        self.security.blacklist_user(company.id(), user_id).await;
        self.security.clear_user(company.id(), user_id).await;
        Ok(json!({ "message": "Đăng xuất thành công" }))
    }

    // ---------------------------------------------------------------- mật khẩu, hồ sơ

    async fn user_for_password(&self, company: CompanyRef, id: i32, current: &str) -> Res<()> {
        let user = self
            .find_by_id(company, id)
            .await?
            .ok_or_else(|| HttpError::not_found("Không tìm thấy người dùng"))?;
        if !login::verify_password(current, &user.password_hash).await {
            return Err(unauthorized("Mật khẩu hiện tại không đúng"));
        }
        Ok(())
    }

    async fn store_password(&self, company: CompanyRef, id: i32, new_password: &str) -> Res<()> {
        let hash = password::hash(new_password.to_owned())
            .await
            .map_err(|e| internal("băm mật khẩu", e))?;
        let mut c = self.conn(company).await?;
        sqlx::query(
            "UPDATE users SET password_hash = $1, password_updated_at = now(), tokens_valid_after = now(), \
             updated_at = now() WHERE id = $2",
        )
        .bind(hash)
        .bind(id)
        .execute(&mut *c)
        .await
        .map_err(|e| internal("đổi mật khẩu", e))?;
        Ok(())
    }

    /// `PATCH /auth/password` (mật khẩu mới tối thiểu 8 ký tự kiểm ở lớp route).
    pub async fn change_password(
        &self,
        company: CompanyRef,
        user_id: i32,
        current: &str,
        new_password: &str,
        ip: Option<&str>,
    ) -> Res<Value> {
        self.user_for_password(company, user_id, current).await?;
        self.store_password(company, user_id, new_password).await?;
        self.security.blacklist_user(company.id(), user_id).await;
        self.log_password_change(company, user_id, "self_change", ip).await;
        Ok(json!({ "message": "Đổi mật khẩu thành công" }))
    }

    /// `POST /auth/reset-password`: tự đặt lại bằng mật khẩu ngẫu nhiên, vẫn phải nhập mật khẩu hiện tại.
    pub async fn reset_my_password(
        &self,
        company: CompanyRef,
        user_id: i32,
        current: &str,
        ip: Option<&str>,
    ) -> Res<Value> {
        self.user_for_password(company, user_id, current).await?;
        let new_password = generate_password(12);
        self.store_password(company, user_id, &new_password).await?;
        self.security.blacklist_user(company.id(), user_id).await;
        self.log_password_change(company, user_id, "self_reset", ip).await;
        Ok(json!({ "newPassword": new_password, "message": "Reset mật khẩu thành công" }))
    }

    /// `PATCH /auth/profile`: chỉ ghi trường có gửi (tên, SĐT; định dạng kiểm ở lớp route).
    pub async fn update_profile(
        &self,
        company: CompanyRef,
        user_id: i32,
        full_name: Option<&str>,
        phone: Patch<&str>,
    ) -> Res<Value> {
        self.find_by_id(company, user_id)
            .await?
            .ok_or_else(|| HttpError::not_found("Không tìm thấy người dùng"))?;
        if full_name.is_none() && phone == Patch::Keep {
            return Ok(json!({ "message": "Không có thông tin cần cập nhật" }));
        }
        let mut c = self.conn(company).await?;
        sqlx::query(
            "UPDATE users SET full_name = COALESCE($1, full_name), \
             phone = CASE WHEN $2 THEN $3 ELSE phone END, updated_at = now() WHERE id = $4",
        )
        .bind(full_name)
        .bind(phone != Patch::Keep)
        .bind(match phone {
            Patch::Set(p) => Some(p),
            _ => None,
        })
        .bind(user_id)
        .execute(&mut *c)
        .await
        .map_err(|e| internal("cập nhật hồ sơ", e))?;
        Ok(json!({ "message": "Cập nhật hồ sơ thành công" }))
    }

    // ---------------------------------------------------------------- avatar

    /// Ảnh đại diện mới: `org_<id>/avatars/` (ảnh cũ `avatars/`, `c<id>/avatars/` vẫn đọc được).
    fn avatar_subdir(company: CompanyRef) -> String {
        format!("org_{}/avatars/", company.id())
    }

    /// `POST /auth/profile/avatar`: JPEG 200x200 `cover`, ảnh cũ chỉ xoá sau khi ảnh mới đã lưu và DB đã trỏ sang.
    pub async fn upload_avatar(&self, company: CompanyRef, user_id: i32, file: Option<Upload>) -> Res<Value> {
        self.find_by_id(company, user_id)
            .await?
            .ok_or_else(|| HttpError::not_found("Không tìm thấy người dùng"))?;
        let file = file.ok_or_else(|| HttpError::bad_request("Vui lòng chọn ảnh để upload"))?;
        if !["image/jpeg", "image/jpg", "image/png", "image/webp"].contains(&file.content_type.as_str()) {
            return Err(HttpError::bad_request(format!(
                "Định dạng ảnh không hợp lệ: {}. Chỉ chấp nhận: JPG, PNG, WebP.",
                file.content_type
            ))
            .into());
        }
        if file.bytes.len() > MAX_AVATAR_BYTES {
            return Err(HttpError::bad_request(format!(
                "Ảnh quá lớn: {:.1}MB. Tối đa 5MB.",
                file.bytes.len() as f64 / 1024.0 / 1024.0
            ))
            .into());
        }
        // `content_type` do client khai: tệp giả ảnh ⇒ 400, không phải 500.
        let jpeg = trinity_docgen::image::avatar_jpeg(&file.bytes)
            .map_err(|_| HttpError::bad_request("Tệp không phải ảnh hợp lệ"))?;
        let subdir = Self::avatar_subdir(company);
        let rel = format!("{subdir}{user_id}_{}.jpg", now_ms());
        self.uploads
            .save(&rel, &jpeg.bytes, "image/jpeg")
            .await
            .map_err(|e| internal("lưu avatar", e))?;
        let url = format!("{UPLOADS_URL_PREFIX}{rel}");
        let mut c = self.conn(company).await?;
        // Khoá dòng và lấy đúng avatar đang có tại thời điểm thay: hai lượt đổi đồng thời không xoá nhầm ảnh của nhau.
        let previous: Option<Option<String>> = sqlx::query_scalar(
            "WITH old AS (SELECT avatar_url FROM users WHERE id = $2 FOR UPDATE) \
             UPDATE users SET avatar_url = $1, updated_at = now() FROM old WHERE users.id = $2 RETURNING old.avatar_url",
        )
        .bind(&url)
        .bind(user_id)
        .fetch_optional(&mut *c)
        .await
        .map_err(|e| internal("cập nhật avatar", e))?;
        let previous = previous.flatten();
        // Chỉ thư mục avatar của công ty này; URL trỏ vào tệp của công ty khác không bao giờ bị xoá.
        if let Some(old) = uploads_rel_path_from_url(previous.as_deref())
            && old.starts_with(&subdir)
        {
            self.uploads.remove(old).await;
        }
        Ok(json!({ "avatar_url": url, "message": "Cập nhật ảnh đại diện thành công" }))
    }
}

/// Mật khẩu ngẫu nhiên: `length - 1` ký tự không nhầm lẫn rồi 1 ký tự đặc biệt (như `generatePassword` của bản TS).
/// Byte lấy từ bộ sinh ngẫu nhiên của hệ điều hành (như `crypto.randomBytes`). `length = 0` ⇒ chuỗi rỗng.
pub fn generate_password(length: usize) -> String {
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    const SPECIAL: &[u8] = b"@#$%&*!";
    if length == 0 {
        return String::new();
    }
    let mut bytes = vec![0u8; length];
    if let Err(e) = getrandom::fill(&mut bytes) {
        // Không có nguồn ngẫu nhiên an toàn thì không tạo mật khẩu yếu: dừng như `randomBytes` ném lỗi.
        panic!("không đọc được nguồn ngẫu nhiên của hệ điều hành: {e}");
    }
    let mut out = String::with_capacity(length);
    for b in &bytes[..length - 1] {
        out.push(char::from(CHARS[usize::from(*b) % CHARS.len()]));
    }
    out.push(char::from(SPECIAL[usize::from(bytes[length - 1]) % SPECIAL.len()]));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mat_khau_ngau_nhien_dung_dang() {
        for _ in 0..50 {
            let p = generate_password(12);
            assert_eq!(p.chars().count(), 12);
            assert!(b"@#$%&*!".contains(&(p.as_bytes()[11])));
            assert!(
                p[..11]
                    .bytes()
                    .all(|b| b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789".contains(&b))
            );
        }
        assert_ne!(generate_password(12), generate_password(12));
        assert_eq!(generate_password(0), "");
        assert_eq!(generate_password(1).len(), 1);
    }

    #[test]
    fn cau_hinh_tu_env() {
        let env = |k: &str| match k {
            "JWT_SECRET" => Some("s".to_owned()),
            "SIGNUP_ENABLED" => Some("false".to_owned()),
            _ => None,
        };
        let c = AuthConfig::from_lookup(env).unwrap();
        assert!(!c.signup_env_on && !c.single_session_env);
        assert!(AuthConfig::from_lookup(|_| None).is_none());
    }
}
