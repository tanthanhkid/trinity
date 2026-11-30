//! Logic admin nền tảng: OTP, phiên, danh sách người dùng, đổi gói.
//!
//! Luật giữ kết nối: gửi thư SMTP chạy ở tác vụ nền KHÔNG giữ kết nối DB (giao dịch đã commit trước khi gửi); số khách của các công
//! ở trang danh sách đếm bằng MỘT hàm SQL sau khi đã trả kết nối đọc người dùng; không giữ hai kết nối trong một giao dịch.

use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use mod_auth::login::{ChallengeHasher, WindowLimiter, new_code8, random_secret, same_hash};
use serde_json::{Value, json};
use trinity_db::Db;
use trinity_db::plans::{self, AuditEntry, Plan, PlanState};
use trinity_kernel::error::HttpError;
use trinity_mail::MailSender;
use trinity_mail::template::{CodePurpose, login_code_mail};

use crate::config::Config;
use crate::dto::{OrgPlanChange, PlanChange, UsersQuery, like_pattern};

/// Hạn của mã OTP (phút).
pub const OTP_TTL_MINUTES: i64 = 10;
/// Số lần nhập sai tối đa cho một mã.
pub const MAX_ATTEMPTS: i32 = 5;
/// Số mã gửi tối đa cho một email trong cửa sổ [`SEND_WINDOW_MINUTES`].
pub const MAX_SENDS_PER_WINDOW: i64 = 6;
pub const SEND_WINDOW_MINUTES: i64 = 15;
/// Khoảng cách tối thiểu giữa hai lần gửi cho cùng email (giây).
pub const RESEND_AFTER_SECS: i64 = 30;
/// Hạn phiên admin (giây): 8 giờ.
pub const SESSION_TTL_SECS: i64 = 8 * 3600;
/// Trần theo IP mỗi giờ: yêu cầu mã / thử mã.
pub const MAX_REQUESTS_PER_IP_HOUR: u32 = 20;
pub const MAX_VERIFIES_PER_IP_HOUR: u32 = 60;
/// Trần TOÀN CỤC mỗi giờ cho việc XIN mã (mọi IP, mọi email): chặn đổ yêu cầu phân tán; không phụ thuộc email nên không lộ gì.
/// KHÔNG có trần toàn cục cho việc nhập mã: mã gắn với nonce của trình duyệt xin nó nên kẻ lạ không đoán được mã của admin, và
/// không để kẻ lạ làm cạn một hạn mức dùng chung khiến admin thật không đăng nhập được.
pub const MAX_REQUESTS_GLOBAL_HOUR: u32 = 200;
/// Số mã gửi tối đa cho một email trong cửa sổ TRƯỢT 24 giờ (đếm từ chính các dòng mã đã gửi, không có mốc đặt lại).
pub const MAX_SENDS_PER_DAY: i64 = 30;
/// Số mã chưa dùng tối đa của MỘT trình duyệt (một nonce) trong cửa sổ [`SEND_WINDOW_MINUTES`].
pub const MAX_SENDS_PER_NONCE_WINDOW: i64 = 3;
/// Cookie giữ nonce của mã vừa xin (httpOnly): mã chỉ nhập được từ đúng trình duyệt đã xin nó.
pub const NONCE_COOKIE: &str = "trinity_pa_otp";

/// Câu trả cho `otp/request`: giống nhau với email trong và ngoài danh sách.
pub const REQUEST_MESSAGE: &str = "Nếu email này thuộc danh sách quản trị, mã đăng nhập đã được gửi tới hộp thư.";
pub const INVALID_CODE: &str = "Mã không đúng hoặc đã hết hạn. Hãy gửi mã mới.";
/// Đăng nhập mật khẩu: trần theo IP (mỗi giờ) và theo cặp email+IP (mỗi giờ). Sai chỉ tính vào cặp email+IP của chính kẻ thử nên
/// không khoá được admin từ IP khác.
pub const MAX_PASSWORD_PER_IP_HOUR: u32 = 30;
pub const MAX_PASSWORD_PER_EMAIL_IP_HOUR: u32 = 8;
/// Một câu chung cho mọi lỗi đăng nhập mật khẩu (email lạ, email không có mật khẩu, mật khẩu sai).
pub const INVALID_PASSWORD: &str = "Email hoặc mật khẩu không đúng.";
pub const UNAUTHORIZED: &str = "Cần đăng nhập quản trị nền tảng";

const HOUR_MS: u64 = 3_600_000;

/// Phiên vừa tạo: token (chỉ trả một lần, đặt vào cookie) và email.
#[derive(Debug, Clone)]
pub struct Session {
    pub token: String,
    pub email: String,
}

pub struct Service {
    db: Db,
    cfg: Config,
    mailer: Option<Arc<dyn MailSender>>,
    hasher: ChallengeHasher,
    limiter: Mutex<WindowLimiter>,
    /// Băm bcrypt của một chuỗi ngẫu nhiên bỏ đi, để so khi email không có băm (cân thời gian đáp).
    dummy_hash: String,
}

fn internal(what: &str, e: impl std::fmt::Display) -> HttpError {
    tracing::error!("[platform-admin] {what}: {e}");
    HttpError::nest(500, None)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Một lần đếm trong cửa sổ 1 giờ của `key`; quá `max` ⇒ 429 (không phụ thuộc email nên không lộ email nào thuộc danh sách).
fn hit(limiter: &Mutex<WindowLimiter>, key: &str, max: u32) -> Result<(), HttpError> {
    let mut l = limiter.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    match l.hit(key, max, HOUR_MS, now_ms()) {
        Some(_) => Err(HttpError::new(429, "Quá nhiều lần thử, vui lòng thử lại sau")),
        None => Ok(()),
    }
}

impl Service {
    pub fn new(db: Db, cfg: Config, mailer: Option<Arc<dyn MailSender>>, jwt_secret: &str) -> Self {
        let dummy_hash = if cfg.password_enabled() {
            let junk = random_secret(16).unwrap_or_default();
            bcrypt::hash(junk, 10).unwrap_or_default()
        } else {
            String::new()
        };
        Self {
            db,
            cfg,
            mailer,
            hasher: ChallengeHasher::new(&format!("platform-admin:{jwt_secret}")),
            limiter: Mutex::new(WindowLimiter::default()),
            dummy_hash,
        }
    }

    pub fn config(&self) -> &Config {
        &self.cfg
    }

    fn limit(&self, key: &str, max: u32) -> Result<(), HttpError> {
        hit(&self.limiter, key, max)
    }

    // ------------------------------------------------------------------------------------------------ OTP

    /// Nonce ngẫu nhiên cho một lần xin mã (đặt vào cookie httpOnly ở trình duyệt xin; chỉ băm của nó nằm trong DB).
    pub fn new_nonce() -> Result<String, HttpError> {
        random_secret(32).map_err(|e| internal("sinh nonce", e))
    }

    /// Yêu cầu mã OTP. Luôn `Ok(())` NGAY với mọi email, cùng một đường (không DB, không thư ở luồng yêu cầu) nên thời gian đáp
    /// không lộ email nào thuộc danh sách; chỉ trần theo IP / toàn cục mới trả 429 (không phụ thuộc email). Việc thật
    /// ([`Service::issue_otp`]) chạy ở tác vụ nền và chỉ làm với email trong danh sách. `nonce` do người gọi sinh
    /// ([`Service::new_nonce`]) và đặt cookie cho trình duyệt; mã chỉ nhập được kèm đúng nonce đó.
    pub async fn request_otp(self: &Arc<Self>, email: &str, ip: &str, nonce: &str) -> Result<(), HttpError> {
        self.limit(&format!("pa-req-ip:{ip}"), MAX_REQUESTS_PER_IP_HOUR)?;
        self.limit("pa-req-global", MAX_REQUESTS_GLOBAL_HOUR)?;
        let email = plans::norm_email(email);
        if self.cfg.is_admin(&email) {
            let this = Arc::clone(self);
            let nonce = nonce.to_owned();
            tokio::spawn(async move {
                if let Err(e) = this.issue_otp(&email, &nonce).await {
                    tracing::error!("[platform-admin] cấp mã OTP lỗi: {e:?}");
                }
            });
        }
        Ok(())
    }

    /// Cấp và gửi mã cho một email ĐÃ nằm trong danh sách admin (gọi ở nền; test gọi thẳng để chờ xong). Vượt trần ⇒ lặng lẽ không
    /// gửi: cửa sổ 15 phút / 30 giây và cửa sổ TRƯỢT 24 giờ ([`MAX_SENDS_PER_DAY`]). Mã mới KHÔNG vô hiệu mã nào khác (mỗi mã gắn
    /// nonce của trình duyệt đã xin nó), nên người khác xin mã dồn không đá văng admin đang nhập.
    pub async fn issue_otp(&self, email: &str, nonce: &str) -> Result<(), HttpError> {
        let email = plans::norm_email(email);
        let Some(mailer) = self.mailer.clone() else {
            tracing::warn!("[platform-admin] chưa cấu hình SMTP: không gửi được mã OTP");
            return Ok(());
        };
        let code = new_code8().map_err(|e| internal("sinh mã", e))?;
        let nonce_hash = self.hasher.token(nonce);
        let hash = self
            .hasher
            .code("platform-admin", &format!("{email}\n{nonce_hash}"), &code);
        {
            let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
                .bind(format!("platform-admin-otp:{email}"))
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("khoá", e))?;
            // Trần theo email chỉ đếm mã CHƯA dùng (admin đăng nhập xong thì không bị trừ); khoảng cách 30 giây và trần
            // theo trình duyệt tính riêng cho nonce này.
            let (recent, day, nonce_recent, since_last): (i64, i64, i64, Option<f64>) = sqlx::query_as(
                "SELECT count(*) FILTER (WHERE consumed_at IS NULL AND created_at > now() - make_interval(mins => $2::int)),
                        count(*) FILTER (WHERE consumed_at IS NULL AND created_at > now() - interval '24 hours'),
                        count(*) FILTER (WHERE nonce_hash = $3 AND consumed_at IS NULL AND created_at > now() - make_interval(mins => $2::int)),
                        extract(epoch FROM now() - max(created_at) FILTER (WHERE nonce_hash = $3))::float8
                   FROM platform_admin_otps WHERE email = $1",
            )
            .bind(&email)
            .bind(SEND_WINDOW_MINUTES as i32)
            .bind(&nonce_hash)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| internal("đếm mã", e))?;
            if recent >= MAX_SENDS_PER_WINDOW
                || day >= MAX_SENDS_PER_DAY
                || nonce_recent >= MAX_SENDS_PER_NONCE_WINDOW
                || since_last.is_some_and(|s| s < RESEND_AFTER_SECS as f64)
            {
                tx.rollback().await.map_err(|e| internal("rollback", e))?;
                return Ok(());
            }
            // Dòng mã giữ 2 ngày (cửa sổ đếm 24 giờ đọc từ đây); dọn dòng cũ hơn.
            sqlx::query("DELETE FROM platform_admin_otps WHERE email = $1 AND created_at < now() - interval '2 days'")
                .bind(&email)
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("dọn mã cũ", e))?;
            // Mã cũ chưa dùng của CÙNG trình duyệt chết đi (chỉ mã mới còn nhập được): giữ số mã sống của một nonce là 1.
            sqlx::query(
                "UPDATE platform_admin_otps SET attempts = $3 WHERE email = $1 AND nonce_hash = $2 AND consumed_at IS NULL",
            )
            .bind(&email)
            .bind(&nonce_hash)
            .bind(MAX_ATTEMPTS)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("vô hiệu mã cũ cùng trình duyệt", e))?;
            sqlx::query(
                "INSERT INTO platform_admin_otps (email, code_hash, nonce_hash, expires_at)
                 VALUES ($1, $2, $3, now() + make_interval(mins => $4::int))",
            )
            .bind(&email)
            .bind(&hash)
            .bind(&nonce_hash)
            .bind(OTP_TTL_MINUTES as i32)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("lưu mã", e))?;
            tx.commit().await.map_err(|e| internal("commit", e))?;
        }
        // Gửi thư KHÔNG giữ kết nối DB (đã commit ở trên); lỗi SMTP chỉ ghi log.
        let mail = login_code_mail(&email, &code, None, OTP_TTL_MINUTES as u32, CodePurpose::PlatformAdmin);
        if let Err(e) = mailer.send(mail).await {
            tracing::error!(
                "[platform-admin] gửi mã OTP tới {} lỗi: {e}",
                mod_auth::mask_email(&email)
            );
        }
        Ok(())
    }

    /// Xác thực mã. Đúng ⇒ phiên admin mới. Sai/hết hạn/email lạ/thiếu nonce ⇒ 401 cùng một câu. Mã gắn với `nonce` của trình duyệt
    /// đã xin nó: chỉ mã có đúng nonce mới được xét, và mỗi mã sai tối đa [`MAX_ATTEMPTS`] lần là chết. Sai KHÔNG khoá email (kẻ lạ
    /// không có nonce của admin nên chỉ đốt mã của chính họ), nên không ai khoá được admin từ ngoài.
    pub async fn verify_otp(&self, email: &str, code: &str, nonce: &str, ip: &str) -> Result<Session, HttpError> {
        self.limit(&format!("pa-verify-ip:{ip}"), MAX_VERIFIES_PER_IP_HOUR)?;
        let email = plans::norm_email(email);
        let invalid = || HttpError::unauthorized(INVALID_CODE);
        if !self.cfg.is_admin(&email) || nonce.is_empty() {
            return Err(invalid());
        }
        let nonce_hash = self.hasher.token(nonce);
        let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("platform-admin-otp:{email}"))
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("khoá", e))?;
        // Mã còn sống ĐÚNG nonce này (có thể không có dòng nào: nonce lạ/hết hạn/đã chết vì sai quá số lần).
        let row: Option<(i64, String)> = sqlx::query_as(
            "SELECT id, code_hash FROM platform_admin_otps
              WHERE email = $1 AND nonce_hash = $2 AND consumed_at IS NULL AND expires_at > now() AND attempts < $3
              ORDER BY id DESC LIMIT 1 FOR UPDATE",
        )
        .bind(&email)
        .bind(&nonce_hash)
        .bind(MAX_ATTEMPTS)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| internal("đọc mã", e))?;
        let Some((id, stored)) = row else {
            tx.rollback().await.map_err(|e| internal("rollback", e))?;
            return Err(invalid());
        };
        let given = self
            .hasher
            .code("platform-admin", &format!("{email}\n{nonce_hash}"), code.trim());
        if !same_hash(&stored, &given) {
            // Chỉ tính lần sai cho đúng mã này, rồi GIỮ (commit) trước khi trả lỗi.
            sqlx::query("UPDATE platform_admin_otps SET attempts = attempts + 1 WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("đếm sai", e))?;
            tx.commit().await.map_err(|e| internal("commit", e))?;
            return Err(invalid());
        }
        // Đúng: dùng mã này (mã của trình duyệt khác vẫn dùng được của nó), cấp phiên.
        sqlx::query("UPDATE platform_admin_otps SET consumed_at = now() WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("dùng mã", e))?;
        let token = random_secret(32).map_err(|e| internal("sinh token", e))?;
        sqlx::query(
            "INSERT INTO platform_admin_sessions (token_hash, email, expires_at)
             VALUES ($1, $2, now() + make_interval(secs => $3::int))",
        )
        .bind(self.hasher.token(&token))
        .bind(&email)
        .bind(SESSION_TTL_SECS as i32)
        .execute(&mut *tx)
        .await
        .map_err(|e| internal("tạo phiên", e))?;
        let _ = sqlx::query("DELETE FROM platform_admin_sessions WHERE expires_at < now()")
            .execute(&mut *tx)
            .await;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        Ok(Session { token, email })
    }

    // ------------------------------------------------------------------------------------------------ mật khẩu

    /// Đăng nhập bằng email + mật khẩu (chỉ khi `PLATFORM_ADMIN_PASSWORD_HASHES` có băm của email đó). Email lạ, email không có
    /// băm, mật khẩu sai ⇒ cùng một 401; email không có băm vẫn tốn một lần so bcrypt giả để thời gian đáp không lộ ra.
    pub async fn password_login(&self, email: &str, password: &str, ip: &str) -> Result<Session, HttpError> {
        let invalid = || HttpError::unauthorized(INVALID_PASSWORD);
        if !self.cfg.password_enabled() {
            return Err(invalid());
        }
        let email = plans::norm_email(email);
        self.limit(&format!("pa-pw-ip:{ip}"), MAX_PASSWORD_PER_IP_HOUR)?;
        self.limit(&format!("pa-pw:{email}:{ip}"), MAX_PASSWORD_PER_EMAIL_IP_HOUR)?;
        let hash = self
            .cfg
            .password_hashes
            .get(&email)
            .filter(|_| self.cfg.is_admin(&email))
            .cloned();
        let known = hash.is_some();
        let hash = hash.unwrap_or_else(|| self.dummy_hash.clone());
        let pw = password.to_owned();
        let ok = tokio::task::spawn_blocking(move || bcrypt::verify(pw, &hash).unwrap_or(false))
            .await
            .map_err(|e| internal("bcrypt", e))?;
        if !(ok && known) {
            return Err(invalid());
        }
        self.new_session(&email).await
    }

    /// Tạo phiên admin mới (cùng bảng, cùng hạn với luồng OTP) và dọn phiên hết hạn.
    async fn new_session(&self, email: &str) -> Result<Session, HttpError> {
        let token = random_secret(32).map_err(|e| internal("sinh token", e))?;
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        sqlx::query(
            "INSERT INTO platform_admin_sessions (token_hash, email, expires_at)
             VALUES ($1, $2, now() + make_interval(secs => $3::int))",
        )
        .bind(self.hasher.token(&token))
        .bind(email)
        .bind(SESSION_TTL_SECS as i32)
        .execute(&mut *c)
        .await
        .map_err(|e| internal("tạo phiên", e))?;
        let _ = sqlx::query("DELETE FROM platform_admin_sessions WHERE expires_at < now()")
            .execute(&mut *c)
            .await;
        Ok(Session {
            token,
            email: email.to_owned(),
        })
    }

    // ------------------------------------------------------------------------------------------------ phiên

    /// Email của phiên nếu token còn hạn VÀ email còn trong `PLATFORM_ADMIN_EMAILS` (gỡ khỏi danh sách là mất quyền ngay).
    pub async fn session_email(&self, token: &str) -> Result<Option<String>, HttpError> {
        if token.is_empty() || token.len() > 200 {
            return Ok(None);
        }
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        let email: Option<String> = sqlx::query_scalar(
            "SELECT email FROM platform_admin_sessions WHERE token_hash = $1 AND expires_at > now()",
        )
        .bind(self.hasher.token(token))
        .fetch_optional(&mut *c)
        .await
        .map_err(|e| internal("đọc phiên", e))?;
        Ok(email.filter(|e| self.cfg.is_admin(e)))
    }

    pub async fn logout(&self, token: &str) -> Result<(), HttpError> {
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| internal("platform", e))?;
        sqlx::query("DELETE FROM platform_admin_sessions WHERE token_hash = $1")
            .bind(self.hasher.token(token))
            .execute(&mut *c)
            .await
            .map_err(|e| internal("đăng xuất", e))?;
        Ok(())
    }

    // ------------------------------------------------------------------------------------------------ người dùng

    /// Danh sách người dùng (tìm theo email, phân trang) kèm gói, số công ty làm chủ và số khách hàng từng công ty.
    pub async fn list_users(&self, q: &UsersQuery) -> Result<Value, HttpError> {
        let pattern = q.q.as_deref().map(like_pattern);
        type UserRow = (
            i32,
            String,
            chrono::DateTime<chrono::Utc>,
            String,
            bool,
            Option<chrono::DateTime<chrono::Utc>>,
            bool,
            i64,
        );
        let (rows, owned): (Vec<UserRow>, Vec<(i32, i64, String)>) = {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            let rows: Vec<UserRow> = sqlx::query_as(
                "SELECT u.id, u.email, u.created_at, COALESCE(p.plan, 'free'), COALESCE(p.enabled, true),
                        p.plan_expires_at, COALESCE(p.plan_expires_at <= now(), false),
                        count(*) OVER ()
                   FROM users u LEFT JOIN user_plans p ON p.email = lower(btrim(u.email))
                  WHERE u.deleted_at IS NULL AND ($1::text IS NULL OR lower(btrim(u.email)) LIKE $1 ESCAPE '\\')
                  ORDER BY lower(btrim(u.email)), u.id
                  LIMIT $2 OFFSET $3",
            )
            .bind(pattern.as_deref())
            .bind(q.per_page)
            .bind((q.page - 1) * q.per_page)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| internal("danh sách người dùng", e))?;
            let ids: Vec<i32> = rows.iter().map(|r| r.0).collect();
            let owned: Vec<(i32, i64, String)> = sqlx::query_as(
                "SELECT m.user_id, o.id, o.name FROM org_members m JOIN orgs o ON o.id = m.org_id
                  WHERE m.role = 'owner' AND m.user_id = ANY($1)
                    AND o.status = 'active' AND m.removed_at IS NULL AND m.status = 'active' ORDER BY o.id",
            )
            .bind(&ids)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| internal("công ty của người dùng", e))?;
            (rows, owned)
        };
        let total = rows.first().map_or(0, |r| r.7);
        // Số khách của mọi công ty trong MỘT lời gọi (hàm SQL `platform_contact_counts`, chỉ chạy được trên kết nối platform),
        // thay cho mỗi công ty một kết nối/một truy vấn. Lỗi đếm không làm hỏng cả danh sách (số khách ra null).
        // Trần đếm theo gói CHỦ SỞ HỮU (gói đang áp dụng): Enterprise ⇒ không đếm (null = không giới hạn); còn lại đếm dừng ở trần + 1.
        let state_of = |plan: &str, enabled: bool, expires_at, expired| {
            Plan::parse(plan).map_or(PlanState::FREE, |plan| PlanState {
                plan,
                enabled,
                expires_at,
                expired,
            })
        };
        let owner_state: std::collections::HashMap<i32, PlanState> = rows
            .iter()
            .map(|(id, _, _, plan, enabled, exp, expired, _)| (*id, state_of(plan, *enabled, *exp, *expired)))
            .collect();
        let mut org_caps: Vec<(i64, Option<i64>)> = owned
            .iter()
            .map(|(uid, org_id, _)| {
                let cap = owner_state
                    .get(uid)
                    .and_then(|s| s.effective().limits().contacts_per_company);
                (*org_id, cap)
            })
            .collect();
        org_caps.sort_unstable();
        org_caps.dedup_by_key(|(o, _)| *o);
        let contacts = self.count_contacts_of(&org_caps).await;
        let data: Vec<Value> = rows
            .iter()
            .map(|(id, email, created_at, plan, enabled, exp, expired, _)| {
                let state = state_of(plan, *enabled, *exp, *expired);
                let companies: Vec<Value> = owned
                    .iter()
                    .filter(|(uid, _, _)| uid == id)
                    .map(|(_, org_id, name)| {
                        json!({
                            "id": org_id, "name": name,
                            "contacts": contacts.get(org_id).copied().flatten(),
                            "contacts_unlimited": state.effective().limits().contacts_per_company.is_none(),
                        })
                    })
                    .collect();
                let contacts_total: i64 = companies.iter().filter_map(|c| c["contacts"].as_i64()).sum();
                json!({
                    "user_id": id,
                    "email": email,
                    "plan": state.plan.as_str(),
                    "enabled": state.enabled,
                    "effective_plan": state.effective().as_str(),
                    "plan_expires_at": state.expires_at,
                    "expired": state.expired,
                    "created_at": created_at,
                    "company_count": companies.len(),
                    "contacts_total": contacts_total,
                    "companies": companies,
                })
            })
            .collect();
        Ok(json!({ "data": data, "total": total, "page": q.page, "per_page": q.per_page }))
    }

    /// Số khách còn hiệu lực của nhiều công ty bằng một câu SQL, DỪNG ở trần + 1 của gói (`None` ở trần = không giới hạn ⇒ không đếm,
    /// giá trị `None`). Lỗi ⇒ bảng rỗng (số khách hiện null), chỉ ghi log.
    async fn count_contacts_of(&self, org_caps: &[(i64, Option<i64>)]) -> std::collections::HashMap<i64, Option<i64>> {
        if org_caps.is_empty() {
            return std::collections::HashMap::new();
        }
        let ids: Vec<i64> = org_caps.iter().map(|(o, _)| *o).collect();
        let caps: Vec<Option<i64>> = org_caps.iter().map(|(_, c)| *c).collect();
        let res: Result<Vec<(i64, Option<i64>)>, String> = async {
            let mut c = self.db.platform().acquire().await.map_err(|e| e.to_string())?;
            sqlx::query_as("SELECT oid, cnt FROM platform_contact_counts($1, $2)")
                .bind(&ids)
                .bind(&caps)
                .fetch_all(&mut *c)
                .await
                .map_err(|e| e.to_string())
        }
        .await;
        match res {
            Ok(rows) => rows.into_iter().collect(),
            Err(e) => {
                tracing::warn!("[platform-admin] đếm khách theo công ty lỗi: {e}");
                std::collections::HashMap::new()
            }
        }
    }

    /// Đổi gói / bật tắt / hạn cho một người dùng. Người dùng phải tồn tại (404). Việc đổi và nhật ký cùng MỘT giao dịch (không có nhật
    /// ký thì không đổi).
    pub async fn change_plan(&self, admin: &str, ch: &PlanChange) -> Result<Value, HttpError> {
        ch.validate()?;
        let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
        let exists: Option<i32> = sqlx::query_scalar(
            "SELECT id FROM users WHERE lower(btrim(email)) = lower(btrim($1)) AND deleted_at IS NULL",
        )
        .bind(&ch.email)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| internal("tìm người dùng", e))?;
        if exists.is_none() {
            return Err(HttpError::not_found("Không tìm thấy người dùng này"));
        }
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("user-plan:{}", plans::norm_email(&ch.email)))
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("khoá", e))?;
        let before = plans::plan_of_email(&mut tx, &ch.email)
            .await
            .map_err(|e| internal("đọc gói", e))?;
        if ch.plan.is_some() || ch.enabled.is_some() {
            let (plan, enabled) = (ch.plan.unwrap_or(before.plan), ch.enabled.unwrap_or(before.enabled));
            plans::set_plan(&mut tx, &ch.email, plan, enabled, admin)
                .await
                .map_err(|e| internal("ghi gói", e))?;
            plans::record_audit(
                &mut tx,
                AuditEntry {
                    action: "user_plan",
                    admin,
                    target_email: Some(&ch.email),
                    old_plan: Some(before.plan.as_str()),
                    new_plan: Some(plan.as_str()),
                    old_enabled: Some(before.enabled),
                    new_enabled: Some(enabled),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| internal("ghi nhật ký", e))?;
        }
        if let Some(exp) = ch.expires_at {
            plans::set_expiry(&mut tx, &ch.email, exp, admin)
                .await
                .map_err(|e| internal("ghi hạn", e))?;
            plans::record_audit(
                &mut tx,
                AuditEntry {
                    action: "user_expiry",
                    admin,
                    target_email: Some(&ch.email),
                    detail: Some(json!({ "old": before.expires_at, "new": exp })),
                    ..Default::default()
                },
            )
            .await
            .map_err(|e| internal("ghi nhật ký", e))?;
        }
        let after = plans::plan_of_email(&mut tx, &ch.email)
            .await
            .map_err(|e| internal("đọc gói", e))?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        Ok(json!({
            "email": ch.email,
            "plan": after.plan.as_str(),
            "enabled": after.enabled,
            "effective_plan": after.effective().as_str(),
            "plan_expires_at": after.expires_at,
            "expired": after.expired,
            "previous": { "plan": before.plan.as_str(), "enabled": before.enabled, "plan_expires_at": before.expires_at },
        }))
    }

    // ------------------------------------------------------------------------------------------------ công ty

    /// Danh sách công ty (tìm theo tên, phân trang): trạng thái, chủ, gói thực tế + nguồn, người dùng x/y, số khách. Mỗi công ty được
    /// đọc bằng chính [`plans::org_plan`] (cùng luật với mọi nơi kiểm hạn mức), trong MỘT giao dịch platform đặt `app.org_id` cục bộ.
    pub async fn list_orgs(&self, q: &UsersQuery) -> Result<Value, HttpError> {
        let pattern = q.q.as_deref().map(like_pattern);
        let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
        let rows: Vec<(i64, String, String, chrono::DateTime<chrono::Utc>, i64)> = sqlx::query_as(
            "SELECT o.id, o.name, o.status, o.created_at, count(*) OVER () FROM orgs o
              WHERE ($1::text IS NULL OR lower(o.name) LIKE $1 ESCAPE '\\')
              ORDER BY o.id LIMIT $2 OFFSET $3",
        )
        .bind(pattern.as_deref())
        .bind(q.per_page)
        .bind((q.page - 1) * q.per_page)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| internal("danh sách công ty", e))?;
        let total = rows.first().map_or(0, |r| r.4);
        let mut data = Vec::with_capacity(rows.len());
        for (id, name, status, created_at, _) in rows {
            let snap = org_snapshot(&mut tx, id)
                .await
                .map_err(|e| internal("gói công ty", e))?;
            data.push(json!({
                "org_id": id, "name": name, "status": status, "created_at": created_at,
                "owner_email": snap.owner_email,
                "plan": snap.plan, "plan_label": snap.label, "source": snap.source,
                "override": snap.override_raw,
                "owner_plan": snap.owner_plan, "plan_expires_at": snap.expires_at, "expired": snap.expired,
                "users": snap.users, "max_users": snap.max_users,
                "contacts": snap.contacts, "max_contacts": snap.max_contacts,
            }));
        }
        tx.rollback().await.map_err(|e| internal("kết thúc", e))?;
        Ok(json!({ "data": data, "total": total, "page": q.page, "per_page": q.per_page }))
    }

    /// Đặt / xoá ghi đè gói của một công ty (`settings.org_plan`). Việc đổi và nhật ký cùng MỘT giao dịch. Công ty phải tồn tại (404).
    pub async fn change_org_plan(&self, admin: &str, ch: &OrgPlanChange) -> Result<Value, HttpError> {
        let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
        let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM orgs WHERE id = $1 FOR UPDATE")
            .bind(ch.org_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| internal("tìm công ty", e))?;
        if exists.is_none() {
            return Err(HttpError::not_found("Không tìm thấy công ty này"));
        }
        use_org(&mut tx, ch.org_id)
            .await
            .map_err(|e| internal("chọn công ty", e))?;
        let old: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'org_plan'")
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| internal("đọc ghi đè", e))?;
        match ch.plan {
            Some(p) => {
                sqlx::query(
                    "INSERT INTO settings (key, value, updated_at) VALUES ('org_plan', $1, now())
                 ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
                )
                .bind(p)
                .execute(&mut *tx)
                .await
            }
            None => {
                sqlx::query("DELETE FROM settings WHERE key = 'org_plan'")
                    .execute(&mut *tx)
                    .await
            }
        }
        .map_err(|e| internal("ghi ghi đè", e))?;
        plans::record_audit(
            &mut tx,
            AuditEntry {
                action: "org_plan",
                admin,
                target_org_id: Some(ch.org_id),
                detail: Some(json!({ "old": old, "new": ch.plan })),
                ..Default::default()
            },
        )
        .await
        .map_err(|e| internal("ghi nhật ký", e))?;
        let snap = org_snapshot(&mut tx, ch.org_id)
            .await
            .map_err(|e| internal("gói công ty", e))?;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        Ok(json!({
            "org_id": ch.org_id, "override": snap.override_raw, "plan": snap.plan, "plan_label": snap.label,
            "source": snap.source, "previous_override": old,
        }))
    }
}

/// Đặt `app.org_id` cục bộ trong giao dịch platform để đọc/ghi bảng của công ty đó.
async fn use_org(tx: &mut sqlx::PgConnection, org_id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT set_config('app.org_id', $1, true)")
        .bind(org_id.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(())
}

struct OrgSnapshot {
    owner_email: Option<String>,
    plan: &'static str,
    label: &'static str,
    source: &'static str,
    override_raw: Option<String>,
    owner_plan: &'static str,
    expires_at: Option<chrono::DateTime<chrono::Utc>>,
    expired: bool,
    users: i64,
    max_users: Option<i64>,
    contacts: Option<i64>,
    max_contacts: Option<i64>,
}

/// Gói thực tế + mức dùng của một công ty (đặt `app.org_id` rồi dùng đúng hàm của mọi nơi kiểm hạn mức). Hạn mức theo GÓI THỰC TẾ
/// (không xét công tắc giới hạn: trang admin luôn thấy gói thật).
async fn org_snapshot(tx: &mut sqlx::PgConnection, org_id: i64) -> Result<OrgSnapshot, sqlx::Error> {
    use_org(tx, org_id).await?;
    let op = plans::org_plan(tx).await?;
    let override_raw: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'org_plan'")
        .fetch_optional(&mut *tx)
        .await?;
    let limits = op.tier.limits();
    let active = trinity_rbac::membership::active_count(tx).await?;
    let pending: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT count(*)::bigint FROM org_invitations i WHERE i.org_id = trinity_org_id() AND {}",
        mod_auth::USABLE_INVITATION_SQL
    )))
    .fetch_one(&mut *tx)
    .await?;
    let contacts = match limits.contacts_per_company {
        Some(cap) => Some(plans::count_contacts_capped(tx, cap + 1).await?),
        None => None,
    };
    Ok(OrgSnapshot {
        owner_email: op.owner_email.clone(),
        plan: op.tier.as_str(),
        label: op.tier.label(),
        source: op.source.as_str(),
        override_raw: override_raw.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()),
        owner_plan: op.owner.plan.as_str(),
        expires_at: op.expires_at(),
        expired: op.source == plans::PlanSource::Owner && op.owner.expired,
        users: active + pending,
        max_users: limits.users_per_company,
        contacts,
        max_contacts: limits.contacts_per_company,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tran_toan_cuc_chan_dong_yeu_cau_phan_tan() {
        let l = Mutex::new(WindowLimiter::default());
        for _ in 0..MAX_REQUESTS_GLOBAL_HOUR {
            hit(&l, "pa-req-global", MAX_REQUESTS_GLOBAL_HOUR).unwrap();
        }
        let e = hit(&l, "pa-req-global", MAX_REQUESTS_GLOBAL_HOUR).unwrap_err();
        assert_eq!(e.status(), 429);
        // Khoá khác không bị ảnh hưởng.
        hit(&l, "pa-verify-ip:1.2.3.4", MAX_VERIFIES_PER_IP_HOUR).unwrap();
    }
}
