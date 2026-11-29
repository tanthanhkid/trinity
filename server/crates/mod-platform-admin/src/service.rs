//! Logic admin nền tảng: OTP, phiên, danh sách người dùng, đổi gói.
//!
//! Luật giữ kết nối: gửi thư SMTP chạy ở tác vụ nền KHÔNG giữ kết nối DB (giao dịch đã commit trước khi gửi); số khách của các công
//! ở trang danh sách đếm bằng MỘT hàm SQL sau khi đã trả kết nối đọc người dùng; không giữ hai kết nối trong một giao dịch.

use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use mod_auth::login::{ChallengeHasher, WindowLimiter, new_code, random_secret, same_hash};
use serde_json::{Value, json};
use trinity_db::Db;
use trinity_db::plans::{self, Plan, PlanState};
use trinity_kernel::error::HttpError;
use trinity_mail::MailSender;
use trinity_mail::template::{CodePurpose, login_code_mail};

use crate::config::Config;
use crate::dto::{PlanChange, UsersQuery, like_pattern};

/// Hạn của mã OTP (phút).
pub const OTP_TTL_MINUTES: i64 = 10;
/// Số lần nhập sai tối đa cho một mã.
pub const MAX_ATTEMPTS: i32 = 5;
/// Số mã gửi tối đa cho một email trong cửa sổ [`SEND_WINDOW_MINUTES`].
pub const MAX_SENDS_PER_WINDOW: i64 = 3;
pub const SEND_WINDOW_MINUTES: i64 = 15;
/// Khoảng cách tối thiểu giữa hai lần gửi cho cùng email (giây).
pub const RESEND_AFTER_SECS: i64 = 30;
/// Hạn phiên admin (giây): 8 giờ.
pub const SESSION_TTL_SECS: i64 = 8 * 3600;
/// Trần theo IP mỗi giờ: yêu cầu mã / thử mã.
pub const MAX_REQUESTS_PER_IP_HOUR: u32 = 20;
pub const MAX_VERIFIES_PER_IP_HOUR: u32 = 60;
/// Trần TOÀN CỤC mỗi giờ (mọi IP, mọi email): chặn đổ yêu cầu phân tán; không phụ thuộc email nên không lộ gì.
pub const MAX_REQUESTS_GLOBAL_HOUR: u32 = 200;
pub const MAX_VERIFIES_GLOBAL_HOUR: u32 = 600;
/// Theo email, xuyên các mã, trong 24 giờ: số mã gửi tối đa và số lần nhập sai tối đa; vượt ⇒ khoá [`LOCK_MINUTES`] phút.
pub const MAX_SENDS_PER_DAY: i32 = 10;
pub const MAX_FAILS_PER_DAY: i32 = 10;
pub const LOCK_MINUTES: i32 = 60;

/// Câu trả cho `otp/request`: giống nhau với email trong và ngoài danh sách.
pub const REQUEST_MESSAGE: &str = "Nếu email này thuộc danh sách quản trị, mã đăng nhập đã được gửi tới hộp thư.";
pub const INVALID_CODE: &str = "Mã không đúng hoặc đã hết hạn. Hãy gửi mã mới.";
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

/// Email đang bị khoá (`locked_until` còn hạn)?
async fn is_locked(tx: &mut sqlx::PgConnection, email: &str) -> Result<bool, HttpError> {
    let locked: Option<bool> =
        sqlx::query_scalar("SELECT locked_until > now() FROM platform_admin_throttle WHERE email = $1")
            .bind(email)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| internal("đọc khoá", e))?
            .flatten();
    Ok(locked.unwrap_or(false))
}

/// Cộng bộ đếm theo email (cửa sổ 24 giờ, hết cửa sổ thì đếm lại từ đầu). Trả `(fails, sends)` sau khi cộng.
async fn bump(tx: &mut sqlx::PgConnection, email: &str, fails: i32, sends: i32) -> Result<(i32, i32), HttpError> {
    sqlx::query_as(
        "INSERT INTO platform_admin_throttle (email, fails, sends, window_start) VALUES ($1, $2, $3, now())
         ON CONFLICT (email) DO UPDATE SET
           fails = CASE WHEN platform_admin_throttle.window_start < now() - interval '24 hours'
                        THEN EXCLUDED.fails ELSE platform_admin_throttle.fails + EXCLUDED.fails END,
           sends = CASE WHEN platform_admin_throttle.window_start < now() - interval '24 hours'
                        THEN EXCLUDED.sends ELSE platform_admin_throttle.sends + EXCLUDED.sends END,
           window_start = CASE WHEN platform_admin_throttle.window_start < now() - interval '24 hours'
                               THEN now() ELSE platform_admin_throttle.window_start END
         RETURNING fails, sends",
    )
    .bind(email)
    .bind(fails)
    .bind(sends)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| internal("đếm theo email", e))
}

/// Khoá email [`LOCK_MINUTES`] phút và đếm lại từ 0 (hết khoá không bị khoá lại ngay vì số cũ).
async fn lock(tx: &mut sqlx::PgConnection, email: &str) -> Result<(), HttpError> {
    sqlx::query(
        "INSERT INTO platform_admin_throttle (email, fails, sends, window_start, locked_until)
         VALUES ($1, 0, 0, now(), now() + make_interval(mins => $2::int))
         ON CONFLICT (email) DO UPDATE SET fails = 0, sends = 0, window_start = now(), locked_until = EXCLUDED.locked_until",
    )
    .bind(email)
    .bind(LOCK_MINUTES)
    .execute(&mut *tx)
    .await
    .map_err(|e| internal("khoá email", e))?;
    Ok(())
}

impl Service {
    pub fn new(db: Db, cfg: Config, mailer: Option<Arc<dyn MailSender>>, jwt_secret: &str) -> Self {
        Self {
            db,
            cfg,
            mailer,
            hasher: ChallengeHasher::new(&format!("platform-admin:{jwt_secret}")),
            limiter: Mutex::new(WindowLimiter::default()),
        }
    }

    pub fn config(&self) -> &Config {
        &self.cfg
    }

    fn limit(&self, key: &str, max: u32) -> Result<(), HttpError> {
        hit(&self.limiter, key, max)
    }

    // ------------------------------------------------------------------------------------------------ OTP

    /// Yêu cầu mã OTP. Luôn `Ok(())` NGAY với mọi email, cùng một đường (không DB, không thư ở luồng yêu cầu) nên thời gian đáp
    /// không lộ email nào thuộc danh sách; chỉ trần theo IP / toàn cục mới trả 429 (không phụ thuộc email). Việc thật
    /// ([`Service::issue_otp`]) chạy ở tác vụ nền và chỉ làm với email trong danh sách.
    pub async fn request_otp(self: &Arc<Self>, email: &str, ip: &str) -> Result<(), HttpError> {
        self.limit(&format!("pa-req-ip:{ip}"), MAX_REQUESTS_PER_IP_HOUR)?;
        self.limit("pa-req-global", MAX_REQUESTS_GLOBAL_HOUR)?;
        let email = plans::norm_email(email);
        if self.cfg.is_admin(&email) {
            let this = Arc::clone(self);
            tokio::spawn(async move {
                if let Err(e) = this.issue_otp(&email).await {
                    tracing::error!("[platform-admin] cấp mã OTP lỗi: {e:?}");
                }
            });
        }
        Ok(())
    }

    /// Cấp và gửi mã cho một email ĐÃ nằm trong danh sách admin (gọi ở nền; test gọi thẳng để chờ xong). Vượt trần ⇒ lặng lẽ không
    /// gửi: cửa sổ 15 phút / 30 giây, và theo email xuyên các mã: quá [`MAX_SENDS_PER_DAY`] mã/24 giờ ⇒ khoá [`LOCK_MINUTES`] phút.
    /// Mã mới KHÔNG vô hiệu mã còn hạn trước đó (chỉ giữ tối đa 2 mã sống) để người khác xin mã dồn không đá văng admin đang nhập.
    pub async fn issue_otp(&self, email: &str) -> Result<(), HttpError> {
        let email = plans::norm_email(email);
        let Some(mailer) = self.mailer.clone() else {
            tracing::warn!("[platform-admin] chưa cấu hình SMTP: không gửi được mã OTP");
            return Ok(());
        };
        let code = new_code().map_err(|e| internal("sinh mã", e))?;
        let hash = self.hasher.code("platform-admin", &email, &code);
        {
            let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
                .bind(format!("platform-admin-otp:{email}"))
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("khoá", e))?;
            if is_locked(&mut tx, &email).await? {
                tx.rollback().await.map_err(|e| internal("rollback", e))?;
                return Ok(());
            }
            let (recent, since_last): (i64, Option<f64>) = sqlx::query_as(
                "SELECT count(*) FILTER (WHERE created_at > now() - make_interval(mins => $2::int)),
                        extract(epoch FROM now() - max(created_at))::float8
                   FROM platform_admin_otps WHERE email = $1",
            )
            .bind(&email)
            .bind(SEND_WINDOW_MINUTES as i32)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| internal("đếm mã", e))?;
            if recent >= MAX_SENDS_PER_WINDOW || since_last.is_some_and(|s| s < RESEND_AFTER_SECS as f64) {
                tx.rollback().await.map_err(|e| internal("rollback", e))?;
                return Ok(());
            }
            let (_, sends) = bump(&mut tx, &email, 0, 1).await?;
            if sends > MAX_SENDS_PER_DAY {
                lock(&mut tx, &email).await?;
                tx.commit().await.map_err(|e| internal("commit", e))?;
                tracing::warn!(
                    "[platform-admin] {} xin quá {MAX_SENDS_PER_DAY} mã/24 giờ: khoá {LOCK_MINUTES} phút",
                    mod_auth::mask_email(&email)
                );
                return Ok(());
            }
            // Giữ mã sống mới nhất (nếu có) và dập các mã sống cũ hơn: tối đa 2 mã sống sau khi chèn mã mới.
            sqlx::query(
                "UPDATE platform_admin_otps SET consumed_at = now()
                  WHERE email = $1 AND consumed_at IS NULL
                    AND id NOT IN (SELECT id FROM platform_admin_otps
                                    WHERE email = $1 AND consumed_at IS NULL AND expires_at > now()
                                    ORDER BY id DESC LIMIT 1)",
            )
            .bind(&email)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("dọn mã cũ", e))?;
            sqlx::query(
                "INSERT INTO platform_admin_otps (email, code_hash, expires_at)
                 VALUES ($1, $2, now() + make_interval(mins => $3::int))",
            )
            .bind(&email)
            .bind(&hash)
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

    /// Xác thực mã. Đúng ⇒ phiên admin mới. Sai/hết hạn/email lạ/đang khoá ⇒ 401 cùng một câu. Mỗi mã sai tối đa [`MAX_ATTEMPTS`] lần;
    /// xuyên các mã, [`MAX_FAILS_PER_DAY`] lần sai trong 24 giờ ⇒ khoá [`LOCK_MINUTES`] phút.
    pub async fn verify_otp(&self, email: &str, code: &str, ip: &str) -> Result<Session, HttpError> {
        self.limit(&format!("pa-verify-ip:{ip}"), MAX_VERIFIES_PER_IP_HOUR)?;
        self.limit("pa-verify-global", MAX_VERIFIES_GLOBAL_HOUR)?;
        let email = plans::norm_email(email);
        let invalid = || HttpError::unauthorized(INVALID_CODE);
        if !self.cfg.is_admin(&email) {
            return Err(invalid());
        }
        let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("platform-admin-otp:{email}"))
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("khoá", e))?;
        if is_locked(&mut tx, &email).await? {
            tx.rollback().await.map_err(|e| internal("rollback", e))?;
            return Err(invalid());
        }
        // Mọi mã còn sống (tối đa 2): đúng mã nào cũng được.
        let rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT id, code_hash FROM platform_admin_otps
              WHERE email = $1 AND consumed_at IS NULL AND expires_at > now() AND attempts < $2
              ORDER BY id DESC LIMIT 3 FOR UPDATE",
        )
        .bind(&email)
        .bind(MAX_ATTEMPTS)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| internal("đọc mã", e))?;
        if rows.is_empty() {
            tx.rollback().await.map_err(|e| internal("rollback", e))?;
            return Err(invalid());
        }
        let given = self.hasher.code("platform-admin", &email, code.trim());
        // Không dừng sớm: so hết các mã để thời gian không lộ mã nào khớp.
        let matched = rows
            .iter()
            .fold(false, |acc, (_, stored)| acc | same_hash(stored, &given));
        if !matched {
            // Tăng số lần sai trên các mã sống VÀ bộ đếm theo email, rồi GIỮ (commit) trước khi trả lỗi.
            sqlx::query(
                "UPDATE platform_admin_otps SET attempts = attempts + 1
                  WHERE email = $1 AND consumed_at IS NULL AND expires_at > now()",
            )
            .bind(&email)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("đếm sai", e))?;
            let (fails, _) = bump(&mut tx, &email, 1, 0).await?;
            if fails >= MAX_FAILS_PER_DAY {
                lock(&mut tx, &email).await?;
                sqlx::query(
                    "UPDATE platform_admin_otps SET consumed_at = now() WHERE email = $1 AND consumed_at IS NULL",
                )
                .bind(&email)
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("huỷ mã khi khoá", e))?;
                tracing::warn!(
                    "[platform-admin] {} nhập sai {fails} lần/24 giờ: khoá {LOCK_MINUTES} phút",
                    mod_auth::mask_email(&email)
                );
            }
            tx.commit().await.map_err(|e| internal("commit", e))?;
            return Err(invalid());
        }
        // Đúng: dùng hết mã sống của email, xoá bộ đếm sai, cấp phiên.
        sqlx::query("UPDATE platform_admin_otps SET consumed_at = now() WHERE email = $1 AND consumed_at IS NULL")
            .bind(&email)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("dùng mã", e))?;
        sqlx::query("UPDATE platform_admin_throttle SET fails = 0 WHERE email = $1")
            .bind(&email)
            .execute(&mut *tx)
            .await
            .map_err(|e| internal("xoá đếm sai", e))?;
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
        // Dọn dòng hết hạn (không quan trọng; mã giữ 2 ngày vì cửa sổ đếm 24 giờ đọc từ đó).
        let _ = sqlx::query("DELETE FROM platform_admin_sessions WHERE expires_at < now()")
            .execute(&mut *tx)
            .await;
        let _ = sqlx::query("DELETE FROM platform_admin_otps WHERE expires_at < now() - interval '2 days'")
            .execute(&mut *tx)
            .await;
        tx.commit().await.map_err(|e| internal("commit", e))?;
        Ok(Session { token, email })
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
        type UserRow = (i32, String, chrono::DateTime<chrono::Utc>, String, bool, i64);
        let (rows, owned): (Vec<UserRow>, Vec<(i32, i64, String)>) = {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            let rows: Vec<UserRow> = sqlx::query_as(
                "SELECT u.id, u.email, u.created_at, COALESCE(p.plan, 'free'), COALESCE(p.enabled, true),
                        count(*) OVER ()
                   FROM users u LEFT JOIN user_plans p ON p.email = lower(u.email)
                  WHERE u.deleted_at IS NULL AND ($1::text IS NULL OR lower(u.email) LIKE $1 ESCAPE '\\')
                  ORDER BY lower(u.email), u.id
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
                  WHERE m.role = 'owner' AND m.user_id = ANY($1) ORDER BY o.id",
            )
            .bind(&ids)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| internal("công ty của người dùng", e))?;
            (rows, owned)
        };
        let total = rows.first().map_or(0, |r| r.5);
        // Số khách của mọi công ty trong MỘT lời gọi (hàm SQL `platform_contact_counts`, chỉ chạy được trên kết nối platform),
        // thay cho mỗi công ty một kết nối/một truy vấn. Lỗi đếm không làm hỏng cả danh sách (số khách ra null).
        let org_ids: Vec<i64> = {
            let mut v: Vec<i64> = owned.iter().map(|(_, org_id, _)| *org_id).collect();
            v.sort_unstable();
            v.dedup();
            v
        };
        let contacts = self.count_contacts_of(&org_ids).await;
        let data: Vec<Value> = rows
            .iter()
            .map(|(id, email, created_at, plan, enabled, _)| {
                let state = Plan::parse(plan).map_or(PlanState::FREE, |plan| PlanState {
                    plan,
                    enabled: *enabled,
                });
                let companies: Vec<Value> = owned
                    .iter()
                    .filter(|(uid, _, _)| uid == id)
                    .map(|(_, org_id, name)| {
                        json!({ "id": org_id, "name": name, "contacts": contacts.get(org_id).copied() })
                    })
                    .collect();
                let contacts_total: i64 = companies.iter().filter_map(|c| c["contacts"].as_i64()).sum();
                json!({
                    "user_id": id,
                    "email": email,
                    "plan": state.plan.as_str(),
                    "enabled": state.enabled,
                    "effective_plan": state.effective().as_str(),
                    "created_at": created_at,
                    "company_count": companies.len(),
                    "contacts_total": contacts_total,
                    "companies": companies,
                })
            })
            .collect();
        Ok(json!({ "data": data, "total": total, "page": q.page, "per_page": q.per_page }))
    }

    /// Số khách còn hiệu lực của nhiều công ty bằng một câu SQL; lỗi ⇒ bảng rỗng (số khách hiện null), chỉ ghi log.
    async fn count_contacts_of(&self, org_ids: &[i64]) -> std::collections::HashMap<i64, i64> {
        if org_ids.is_empty() {
            return std::collections::HashMap::new();
        }
        let res: Result<Vec<(i64, i64)>, String> = async {
            let mut c = self.db.platform().acquire().await.map_err(|e| e.to_string())?;
            sqlx::query_as("SELECT oid, cnt FROM platform_contact_counts($1)")
                .bind(org_ids)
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

    /// Đổi gói / bật tắt cho một người dùng. Người dùng phải tồn tại (404). Ghi nhật ký sau khi đã lưu: lỗi nhật ký chỉ ghi log.
    pub async fn change_plan(&self, admin: &str, ch: &PlanChange) -> Result<Value, HttpError> {
        ch.validate()?;
        let (before, after) = {
            let mut tx = self.db.platform().begin().await.map_err(|e| internal("platform", e))?;
            let exists: Option<i32> =
                sqlx::query_scalar("SELECT id FROM users WHERE lower(email) = $1 AND deleted_at IS NULL")
                    .bind(&ch.email)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|e| internal("tìm người dùng", e))?;
            if exists.is_none() {
                return Err(HttpError::not_found("Không tìm thấy người dùng này"));
            }
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
                .bind(format!("user-plan:{}", ch.email))
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("khoá", e))?;
            let before = plans::plan_of_email(&mut tx, &ch.email)
                .await
                .map_err(|e| internal("đọc gói", e))?;
            let after = PlanState {
                plan: ch.plan.unwrap_or(before.plan),
                enabled: ch.enabled.unwrap_or(before.enabled),
            };
            plans::set_plan(&mut tx, &ch.email, after.plan, after.enabled, admin)
                .await
                .map_err(|e| internal("ghi gói", e))?;
            tx.commit().await.map_err(|e| internal("commit", e))?;
            (before, after)
        };
        // Nhật ký: ghi phụ, không làm hỏng việc chính.
        if let Err(e) = self.audit(admin, &ch.email, before, after).await {
            tracing::error!("[platform-admin] ghi nhật ký đổi gói {} lỗi: {e}", ch.email);
        }
        Ok(json!({
            "email": ch.email,
            "plan": after.plan.as_str(),
            "enabled": after.enabled,
            "effective_plan": after.effective().as_str(),
            "previous": { "plan": before.plan.as_str(), "enabled": before.enabled },
        }))
    }

    async fn audit(&self, admin: &str, target: &str, before: PlanState, after: PlanState) -> Result<(), sqlx::Error> {
        let mut c = self
            .db
            .platform()
            .acquire()
            .await
            .map_err(|e| sqlx::Error::Protocol(e.to_string()))?;
        sqlx::query(
            "INSERT INTO platform_admin_audit (admin_email, target_email, old_plan, new_plan, old_enabled, new_enabled)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(admin)
        .bind(target)
        .bind(before.plan.as_str())
        .bind(after.plan.as_str())
        .bind(before.enabled)
        .bind(after.enabled)
        .execute(&mut *c)
        .await?;
        Ok(())
    }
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
        hit(&l, "pa-verify-global", MAX_VERIFIES_GLOBAL_HOUR).unwrap();
    }
}
