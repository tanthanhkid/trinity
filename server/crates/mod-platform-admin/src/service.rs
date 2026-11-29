//! Logic admin nền tảng: OTP, phiên, danh sách người dùng, đổi gói.
//!
//! Luật giữ kết nối: gửi thư SMTP chạy ở tác vụ nền KHÔNG giữ kết nối DB; đếm khách hàng của từng công ty mở kết nối của đúng
//! công ty đó SAU khi đã trả kết nối platform; không giữ hai kết nối trong một giao dịch.

use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use mod_auth::login::{ChallengeHasher, WindowLimiter, new_code, random_secret, same_hash};
use serde_json::{Value, json};
use trinity_db::plans::{self, Plan, PlanState};
use trinity_db::{Db, OrgRef};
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
        let mut l = self.limiter.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match l.hit(key, max, HOUR_MS, now_ms()) {
            Some(_) => Err(HttpError::new(429, "Quá nhiều lần thử, vui lòng thử lại sau")),
            None => Ok(()),
        }
    }

    // ------------------------------------------------------------------------------------------------ OTP

    /// Yêu cầu mã OTP. Luôn `Ok(())` với mọi email (không lộ email nào thuộc danh sách); chỉ trần theo IP mới trả 429.
    /// Email ngoài danh sách, vượt trần gửi hoặc chưa cấu hình thư ⇒ lặng lẽ không gửi.
    pub async fn request_otp(&self, email: &str, ip: &str) -> Result<(), HttpError> {
        self.limit(&format!("pa-req-ip:{ip}"), MAX_REQUESTS_PER_IP_HOUR)?;
        let email = plans::norm_email(email);
        if !self.cfg.is_admin(&email) {
            return Ok(());
        }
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
            // Mã mới thay mã cũ: chỉ một mã còn hiệu lực mỗi email (không cho thử 5 lần trên từng mã).
            sqlx::query("UPDATE platform_admin_otps SET consumed_at = now() WHERE email = $1 AND consumed_at IS NULL")
                .bind(&email)
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("huỷ mã cũ", e))?;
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
        // Gửi ở nền, không giữ kết nối DB; lỗi SMTP chỉ ghi log (phản hồi không đổi).
        let mail = login_code_mail(&email, &code, None, OTP_TTL_MINUTES as u32, CodePurpose::PlatformAdmin);
        let masked = mod_auth::mask_email(&email);
        tokio::spawn(async move {
            if let Err(e) = mailer.send(mail).await {
                tracing::error!("[platform-admin] gửi mã OTP tới {masked} lỗi: {e}");
            }
        });
        Ok(())
    }

    /// Xác thực mã. Đúng ⇒ phiên admin mới. Sai/hết hạn/email lạ ⇒ 401 cùng một câu; sai tối đa [`MAX_ATTEMPTS`] lần mỗi mã.
    pub async fn verify_otp(&self, email: &str, code: &str, ip: &str) -> Result<Session, HttpError> {
        self.limit(&format!("pa-verify-ip:{ip}"), MAX_VERIFIES_PER_IP_HOUR)?;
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
        let row: Option<(i64, String)> = sqlx::query_as(
            "SELECT id, code_hash FROM platform_admin_otps
              WHERE email = $1 AND consumed_at IS NULL AND expires_at > now() AND attempts < $2
              ORDER BY id DESC LIMIT 1 FOR UPDATE",
        )
        .bind(&email)
        .bind(MAX_ATTEMPTS)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| internal("đọc mã", e))?;
        let Some((id, stored)) = row else {
            tx.rollback().await.map_err(|e| internal("rollback", e))?;
            return Err(invalid());
        };
        let given = self.hasher.code("platform-admin", &email, code.trim());
        if !same_hash(&stored, &given) {
            // Tăng số lần sai và GIỮ (commit) trước khi trả lỗi.
            sqlx::query("UPDATE platform_admin_otps SET attempts = attempts + 1 WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|e| internal("đếm sai", e))?;
            tx.commit().await.map_err(|e| internal("commit", e))?;
            return Err(invalid());
        }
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
        // Dọn dòng hết hạn (không quan trọng).
        let _ = sqlx::query("DELETE FROM platform_admin_sessions WHERE expires_at < now()")
            .execute(&mut *tx)
            .await;
        let _ = sqlx::query("DELETE FROM platform_admin_otps WHERE expires_at < now() - interval '1 day'")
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
        // Số khách hàng từng công ty: mỗi công ty một kết nối riêng (bảng khách có RLS theo tổ chức), nối tiếp nhau.
        let mut contacts: std::collections::HashMap<i64, Option<i64>> = std::collections::HashMap::new();
        for (_, org_id, _) in &owned {
            if contacts.contains_key(org_id) {
                continue;
            }
            contacts.insert(*org_id, self.count_org_contacts(*org_id).await);
        }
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
                        json!({ "id": org_id, "name": name, "contacts": contacts.get(org_id).copied().flatten() })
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

    /// Số khách còn hiệu lực của một công ty; công ty không dùng được (tạm khoá, lỗi) ⇒ `None` (không làm hỏng cả danh sách).
    async fn count_org_contacts(&self, org_id: i64) -> Option<i64> {
        let org = OrgRef::new(org_id).ok()?;
        let tenant = match self.db.tenant(org).await {
            Ok(t) => t,
            Err(e) => {
                tracing::warn!("[platform-admin] không mở được công ty {org_id}: {e}");
                return None;
            }
        };
        let mut c = tenant.acquire().await.ok()?;
        plans::count_contacts(&mut c).await.ok()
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
