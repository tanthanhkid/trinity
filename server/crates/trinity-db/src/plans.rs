//! Gói dịch vụ theo người dùng (email) và hạn mức (docs/goi-dich-vu.md).
//!
//! | Gói | Công ty mỗi chủ | Khách hàng mỗi công ty |
//! |---|---|---|
//! | `free` | 1 | 50 |
//! | `pro` | 3 | 5000 |
//! | `enterprise` | không giới hạn | không giới hạn |
//!
//! Gói nằm ở bảng `user_plans` (khoá = email viết thường). Không có dòng = `free`; `enabled = false` = rơi về `free`. Gói của một
//! tổ chức là gói của CHỦ SỞ HỮU của nó (`org_members.role = 'owner'`). Mọi module cần kiểm hạn mức gọi các hàm ở đây
//! ([`check_can_create_org`], [`contact_limit_hit`]) để thông điệp và cách đếm chỉ có một chỗ.
//!
//! Hạn mức kiểm bằng `COUNT` trước khi ghi, không khoá bảng: hai request cùng lúc sát trần có thể vượt vài bản ghi (với công ty
//! mới thì [`check_can_create_org`] chạy trong giao dịch giữ khoá advisory theo chủ nên không vượt).

use std::sync::atomic::{AtomicU8, Ordering};

use sqlx::PgConnection;
use trinity_kernel::error::{AppError, HttpError};

/// Tên biến môi trường bật giới hạn gói.
pub const LIMITS_ENV: &str = "PLAN_LIMITS_ENABLED";

/// 0 = chưa quyết (đọc env lần đầu), 1 = tắt, 2 = bật.
static LIMITS: AtomicU8 = AtomicU8::new(0);

/// Giá trị hợp lệ của [`LIMITS_ENV`]: `true/1/yes/on` ⇒ bật, `false/0/no/off` hoặc để trống ⇒ tắt, khác ⇒ `None` (cấu hình sai).
pub fn parse_limits_flag(v: &str) -> Option<bool> {
    match v.trim().to_ascii_lowercase().as_str() {
        "" | "false" | "0" | "no" | "off" => Some(false),
        "true" | "1" | "yes" | "on" => Some(true),
        _ => None,
    }
}

/// Có áp giới hạn gói không? MẶC ĐỊNH TẮT (bản tự cài mã nguồn mở: mọi người dùng như Enterprise); bản SaaS đặt
/// `PLAN_LIMITS_ENABLED=true`. Tắt thì chỉ bỏ việc CHẶN: bảng gói, trang `/platform-admin` và đổi gói vẫn chạy.
pub fn limits_enabled() -> bool {
    match LIMITS.load(Ordering::Relaxed) {
        1 => false,
        2 => true,
        _ => {
            let on = std::env::var(LIMITS_ENV)
                .ok()
                .and_then(|v| parse_limits_flag(&v))
                .unwrap_or(false);
            LIMITS.store(if on { 2 } else { 1 }, Ordering::Relaxed);
            on
        }
    }
}

/// Đặt cứng công tắc (test, hoặc khởi động theo cấu hình đã kiểm).
pub fn set_limits_enabled(on: bool) {
    LIMITS.store(if on { 2 } else { 1 }, Ordering::Relaxed);
}

/// Gói dịch vụ.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Plan {
    Free,
    Pro,
    Enterprise,
}

/// Hạn mức của một gói; `None` = không giới hạn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub companies: Option<i64>,
    pub contacts_per_company: Option<i64>,
}

impl Plan {
    pub const ALL: [Self; 3] = [Self::Free, Self::Pro, Self::Enterprise];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Free => "free",
            Self::Pro => "pro",
            Self::Enterprise => "enterprise",
        }
    }

    /// Tên hiển thị (tiếng Việt).
    pub fn label(self) -> &'static str {
        match self {
            Self::Free => "Free",
            Self::Pro => "Pro",
            Self::Enterprise => "Enterprise",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "free" => Some(Self::Free),
            "pro" => Some(Self::Pro),
            "enterprise" => Some(Self::Enterprise),
            _ => None,
        }
    }

    pub fn limits(self) -> Limits {
        match self {
            Self::Free => Limits {
                companies: Some(1),
                contacts_per_company: Some(50),
            },
            Self::Pro => Limits {
                companies: Some(3),
                contacts_per_company: Some(5000),
            },
            Self::Enterprise => Limits {
                companies: None,
                contacts_per_company: None,
            },
        }
    }
}

/// Gói ghi trong `user_plans` kèm cờ bật/tắt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlanState {
    pub plan: Plan,
    pub enabled: bool,
}

impl PlanState {
    /// Người chưa có dòng: gói Free, đang bật.
    pub const FREE: Self = Self {
        plan: Plan::Free,
        enabled: true,
    };

    /// Gói thực sự áp dụng: tắt ⇒ rơi về Free.
    pub fn effective(self) -> Plan {
        if self.enabled { self.plan } else { Plan::Free }
    }

    /// Gói dùng để TÍNH hạn mức: công tắc [`limits_enabled`] tắt ⇒ mọi người như Enterprise.
    pub fn for_limits(self) -> Plan {
        if limits_enabled() {
            self.effective()
        } else {
            Plan::Enterprise
        }
    }
}

/// Hạn mức đã chạm (để dựng câu trả cho người dùng).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanLimit {
    pub kind: LimitKind,
    pub plan: Plan,
    pub limit: i64,
    /// Gói đã bị tắt nên tính như Free.
    pub disabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitKind {
    Companies,
    Contacts,
}

impl LimitKind {
    /// Nhãn `error` của body 403, để web nhận ra mà báo thân thiện.
    pub fn code(self) -> &'static str {
        match self {
            Self::Companies => "plan_limit_companies",
            Self::Contacts => "plan_limit_contacts",
        }
    }
}

impl PlanLimit {
    pub fn message(&self) -> String {
        let name = self.plan.label();
        let off = if self.disabled {
            " (gói của chủ sở hữu đang tắt nên tính như Free)"
        } else {
            ""
        };
        match self.kind {
            LimitKind::Companies => {
                format!("Gói {name}{off} chỉ được {} công ty, nâng gói để tạo thêm.", self.limit)
            }
            LimitKind::Contacts => format!(
                "Gói {name}{off} chỉ được tối đa {} khách hàng mỗi công ty. Hãy nâng gói để thêm khách hàng.",
                self.limit
            ),
        }
    }

    /// 403 kèm nhãn `error` = [`LimitKind::code`].
    pub fn http(&self) -> HttpError {
        HttpError::with_label(403, self.message(), self.kind.code())
    }
}

impl From<PlanLimit> for HttpError {
    fn from(l: PlanLimit) -> Self {
        l.http()
    }
}

/// Chuẩn hoá email để SO SÁNH trong Rust (danh sách admin, khoá khoá-advisory): bỏ khoảng trắng hai đầu + chữ thường.
///
/// KHOÁ trong DB (`user_plans.email`, chỉ mục `users_lower_email_idx`, chính sách RLS, backfill) luôn do CHÍNH SQL tính bằng
/// [`EMAIL_KEY_SQL`] = `lower(btrim(...))`; mọi truy vấn ở đây gắn email bằng biểu thức đó chứ không bind chuỗi đã chuẩn hoá bằng Rust,
/// nên Rust và SQL không thể lệch nhau kể cả với ký tự ngoài ASCII.
pub fn norm_email(email: &str) -> String {
    email.trim().to_lowercase()
}

/// Biểu thức SQL chuẩn hoá email thành khoá gói: `lower(btrim(x))`. Dùng thống nhất ở mọi truy vấn, chỉ mục và migration.
pub const EMAIL_KEY_SQL: &str = "lower(btrim($1))";

/// Gói của một email (không có dòng ⇒ [`PlanState::FREE`]). Một câu SQL, chạy được trên kết nối tổ chức (chỉ thấy người cùng
/// tổ chức) lẫn kết nối platform (thấy tất cả).
pub async fn plan_of_email(conn: &mut PgConnection, email: &str) -> Result<PlanState, sqlx::Error> {
    let row: Option<(String, bool)> =
        sqlx::query_as("SELECT plan, enabled FROM user_plans WHERE email = lower(btrim($1))")
            .bind(email)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(row
        .and_then(|(p, enabled)| Plan::parse(&p).map(|plan| PlanState { plan, enabled }))
        .unwrap_or(PlanState::FREE))
}

/// Gói của chủ sở hữu tổ chức của phiên (`app.org_id`). Tổ chức không có chủ ⇒ Free.
pub async fn org_plan(conn: &mut PgConnection) -> Result<PlanState, sqlx::Error> {
    let row: Option<(String, bool)> = sqlx::query_as(
        "SELECT p.plan, p.enabled FROM org_members m
           JOIN users u ON u.id = m.user_id
           JOIN user_plans p ON p.email = lower(btrim(u.email))
          WHERE m.org_id = trinity_org_id() AND m.role = 'owner'",
    )
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row
        .and_then(|(p, enabled)| Plan::parse(&p).map(|plan| PlanState { plan, enabled }))
        .unwrap_or(PlanState::FREE))
}

/// Số khách hàng còn hiệu lực của tổ chức của phiên (khách đã xoá mềm không tính).
pub async fn count_contacts(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT count(*) FROM contacts WHERE deleted_at IS NULL")
        .fetch_one(&mut *conn)
        .await
}

/// Như [`count_contacts`] nhưng dừng đếm ở `cap` dòng (nhanh với công ty hàng nghìn khách): kết quả `≥ cap` nghĩa là "từ `cap` trở lên".
pub async fn count_contacts_capped(conn: &mut PgConnection, cap: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT count(*) FROM (SELECT 1 FROM contacts WHERE deleted_at IS NULL LIMIT $1) t")
        .bind(cap)
        .fetch_one(&mut *conn)
        .await
}

/// Công ty của phiên đã đủ trần khách hàng của gói chủ sở hữu chưa? `Some` = đã chạm trần, KHÔNG được tạo thêm.
///
/// Gọi TRƯỚC câu `INSERT INTO contacts` (trên cùng kết nối/giao dịch). Gói không giới hạn thì không đếm (một truy vấn nhẹ).
pub async fn contact_limit_hit(conn: &mut PgConnection) -> Result<Option<PlanLimit>, sqlx::Error> {
    contact_limit_hit_adding(conn, 1).await
}

/// Như [`contact_limit_hit`] nhưng cho việc thêm `add` khách một lúc (khôi phục hàng loạt): `Some` nếu số khách hiện có + `add` vượt trần.
/// Tắt giới hạn ([`limits_enabled`] = false) ⇒ trả sớm, KHÔNG đụng DB.
pub async fn contact_limit_hit_adding(conn: &mut PgConnection, add: i64) -> Result<Option<PlanLimit>, sqlx::Error> {
    if !limits_enabled() || add <= 0 {
        return Ok(None);
    }
    let state = org_plan(conn).await?;
    let plan = state.for_limits();
    let Some(limit) = plan.limits().contacts_per_company else {
        return Ok(None);
    };
    // Đếm tối đa `limit` dòng: nhanh kể cả công ty có hàng nghìn khách.
    let n = count_contacts_capped(conn, limit).await?;
    Ok((n + add > limit).then_some(PlanLimit {
        kind: LimitKind::Contacts,
        plan,
        limit,
        disabled: !state.enabled && state.plan != Plan::Free,
    }))
}

/// Đường tạo khách do NGƯỜI DÙNG/API gọi: đã chạm trần ⇒ 403 [`PlanLimit::http`], không thì `Ok`.
#[allow(clippy::result_large_err)] // `AppError` là kiểu lỗi chung của các mô-đun gọi (khớp `#![allow]` của họ)
pub async fn assert_contact_capacity(conn: &mut PgConnection) -> Result<(), AppError> {
    assert_contact_capacity_for(conn, 1).await
}

/// Như [`assert_contact_capacity`] cho việc thêm `add` khách một lúc (khôi phục hàng loạt).
#[allow(clippy::result_large_err)]
pub async fn assert_contact_capacity_for(conn: &mut PgConnection, add: i64) -> Result<(), AppError> {
    match contact_limit_hit_adding(conn, add).await {
        Ok(None) => Ok(()),
        Ok(Some(limit)) => Err(limit.http().into()),
        Err(e) => Err(crate::pg_error::app_error(&e)),
    }
}

/// Đường tạo khách TỰ ĐỘNG (tin nhắn Facebook/Zalo, bình luận, Lead Ads…): `true` = còn chỗ. Chạm trần ⇒ `false` và ghi cảnh
/// báo, để người gọi bỏ qua việc tạo khách mà vẫn lưu tin/ghi nhận sự kiện như thường.
#[allow(clippy::result_large_err)] // `AppError` là kiểu lỗi chung của các mô-đun gọi (khớp `#![allow]` của họ)
pub async fn has_contact_capacity(conn: &mut PgConnection, source: &str) -> Result<bool, AppError> {
    match contact_limit_hit(conn).await {
        Ok(None) => Ok(true),
        Ok(Some(limit)) => {
            tracing::warn!(
                "Không tạo khách từ {source}: {} (đã đủ {} khách hàng của gói {})",
                limit.message(),
                limit.limit,
                limit.plan.label()
            );
            Ok(false)
        }
        Err(e) => Err(crate::pg_error::app_error(&e)),
    }
}

/// Số công ty mà người dùng đang làm chủ sở hữu (kết nối platform: thấy mọi tổ chức).
pub async fn count_owned_orgs(conn: &mut PgConnection, user_id: i32) -> Result<i64, sqlx::Error> {
    // Cùng bộ lọc với `Platform::memberships`: công ty đã xoá / thành viên bị gỡ hoặc khoá không tính ⇒ xoá công ty thì được tạo lại.
    sqlx::query_scalar(
        "SELECT count(*) FROM org_members m JOIN orgs o ON o.id = m.org_id
          WHERE m.user_id = $1 AND m.role = 'owner' AND o.status = 'active' AND m.removed_at IS NULL AND m.status = 'active'",
    )
    .bind(user_id)
    .fetch_one(&mut *conn)
    .await
}

/// Người dùng này có tạo thêm được một công ty (làm chủ sở hữu) không? `Some` = đã đủ số công ty của gói. Chạy trên kết nối
/// platform. Người dùng chưa có tài khoản (đăng ký mới) chưa làm chủ công ty nào: gọi với `user_id = None` ⇒ luôn được.
pub async fn org_limit_hit(conn: &mut PgConnection, user_id: Option<i32>) -> Result<Option<PlanLimit>, sqlx::Error> {
    let Some(user_id) = user_id else {
        return Ok(None);
    };
    let email: Option<String> = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&mut *conn)
        .await?;
    let state = match email {
        Some(e) => plan_of_email(conn, &e).await?,
        None => PlanState::FREE,
    };
    let plan = state.for_limits();
    let Some(limit) = plan.limits().companies else {
        return Ok(None);
    };
    let owned = count_owned_orgs(conn, user_id).await?;
    Ok((owned >= limit).then_some(PlanLimit {
        kind: LimitKind::Companies,
        plan,
        limit,
        disabled: !state.enabled && state.plan != Plan::Free,
    }))
}

/// Gói đang áp dụng (theo [`PlanState::for_limits`]) của người dùng `user_id`; chưa có tài khoản/dòng ⇒ Free (hoặc Enterprise khi
/// tắt giới hạn). Chạy trên kết nối platform.
pub async fn effective_plan_of_user(conn: &mut PgConnection, user_id: i32) -> Result<Plan, sqlx::Error> {
    let email: Option<String> = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&mut *conn)
        .await?;
    let state = match email {
        Some(e) => plan_of_email(conn, &e).await?,
        None => PlanState::FREE,
    };
    Ok(state.for_limits())
}

impl Plan {
    /// Thứ hạng gói (Free < Pro < Enterprise) để so sánh khi chuyển quyền chủ.
    pub fn rank(self) -> u8 {
        match self {
            Self::Free => 0,
            Self::Pro => 1,
            Self::Enterprise => 2,
        }
    }
}

/// Ghi gói của một email (tạo hoặc đổi). Kết nối platform. Trả gói TRƯỚC khi đổi (`None` = chưa có dòng).
pub async fn set_plan(
    conn: &mut PgConnection,
    email: &str,
    plan: Plan,
    enabled: bool,
    updated_by: &str,
) -> Result<Option<PlanState>, sqlx::Error> {
    let before: Option<(String, bool)> =
        sqlx::query_as("SELECT plan, enabled FROM user_plans WHERE email = lower(btrim($1)) FOR UPDATE")
            .bind(email)
            .fetch_optional(&mut *conn)
            .await?;
    sqlx::query(
        "INSERT INTO user_plans (email, plan, enabled, updated_by) VALUES (lower(btrim($1)), $2, $3, $4)
         ON CONFLICT (email) DO UPDATE SET plan = EXCLUDED.plan, enabled = EXCLUDED.enabled,
                                           updated_at = now(), updated_by = EXCLUDED.updated_by",
    )
    .bind(email)
    .bind(plan.as_str())
    .bind(enabled)
    .bind(updated_by)
    .execute(&mut *conn)
    .await?;
    Ok(before.and_then(|(p, e)| Plan::parse(&p).map(|plan| PlanState { plan, enabled: e })))
}

/// Ghi một dòng nhật ký đổi gói (`platform_admin_audit`). Kết nối platform; `admin` là người/hệ thống gây ra thay đổi.
pub async fn record_audit(
    conn: &mut PgConnection,
    admin: &str,
    target_email: &str,
    before: Option<PlanState>,
    after: PlanState,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO platform_admin_audit (admin_email, target_email, old_plan, new_plan, old_enabled, new_enabled)
         VALUES ($1, lower(btrim($2)), $3, $4, $5, $6)",
    )
    .bind(admin)
    .bind(target_email)
    .bind(before.map(|b| b.plan.as_str()))
    .bind(after.plan.as_str())
    .bind(before.map(|b| b.enabled))
    .bind(after.enabled)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Người dùng ĐỔI EMAIL ⇒ gói đi theo người (khoá `user_plans` là email): ghi gói hiện có của email cũ (không dòng ⇒ Free) vào
/// email mới, bỏ dòng email cũ nếu không còn tài khoản nào dùng nó, ghi nhật ký. Gọi SAU câu `UPDATE users SET email`, CÙNG giao dịch
/// platform. Gói của người dùng thắng dòng sẵn có của email mới (không ai thừa hưởng gói đặt sẵn cho một email chưa dùng).
pub async fn move_plan_on_email_change(
    conn: &mut PgConnection,
    old_email: &str,
    new_email: &str,
    changed_by: &str,
) -> Result<(), sqlx::Error> {
    let mine = plan_of_email(conn, old_email).await?;
    let prior = set_plan(conn, new_email, mine.plan, mine.enabled, changed_by).await?;
    sqlx::query(
        "DELETE FROM user_plans WHERE email = lower(btrim($1)) AND email <> lower(btrim($2))
            AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(btrim(u.email)) = lower(btrim($1)))",
    )
    .bind(old_email)
    .bind(new_email)
    .execute(&mut *conn)
    .await?;
    record_audit(
        conn,
        &format!("{changed_by}: {} -> {}", norm_email(old_email), norm_email(new_email)),
        new_email,
        prior.or(Some(PlanState::FREE)),
        mine,
    )
    .await
}

/// Ghi dòng `free` cho một email mới đăng ký (không đè nếu đã có).
pub async fn ensure_free(conn: &mut PgConnection, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO user_plans (email, plan, enabled, updated_by) VALUES (lower(btrim($1)), 'free', true, 'signup') ON CONFLICT (email) DO NOTHING")
        .bind(email)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Bù gói cho người dùng LỌT KHE CHUYỂN GIAO: người tạo bởi bản chạy trước khi có gói (sau lúc migration 0039 backfill, trước lúc bản
/// mới thay thế) không có dòng `user_plans` nên sẽ bị tính Free. Chạy mỗi lần máy chủ khởi động, lặp lại được: lần đầu ghi mốc
/// `plan_rollout.started_at`; chỉ người có `created_at` TRƯỚC mốc và chưa có dòng mới được ghi `enterprise`. Người đăng ký sau mốc
/// luôn qua [`ensure_free`], nên người không dòng nào sau mốc vẫn là Free. Kết nối platform. Trả số dòng đã ghi.
pub async fn backfill_legacy_users(conn: &mut PgConnection) -> Result<u64, sqlx::Error> {
    sqlx::query("INSERT INTO plan_rollout (id, started_at) VALUES (1, now()) ON CONFLICT (id) DO NOTHING")
        .execute(&mut *conn)
        .await?;
    let r = sqlx::query(
        "INSERT INTO user_plans (email, plan, enabled, updated_by)
         SELECT DISTINCT lower(btrim(u.email)), 'enterprise', true, 'startup-backfill'
           FROM users u, plan_rollout r
          WHERE r.id = 1 AND u.created_at < r.started_at
         ON CONFLICT (email) DO NOTHING",
    )
    .execute(&mut *conn)
    .await?;
    Ok(r.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn han_muc_tung_goi() {
        assert_eq!(
            Plan::Free.limits(),
            Limits {
                companies: Some(1),
                contacts_per_company: Some(50)
            }
        );
        assert_eq!(
            Plan::Pro.limits(),
            Limits {
                companies: Some(3),
                contacts_per_company: Some(5000)
            }
        );
        assert_eq!(
            Plan::Enterprise.limits(),
            Limits {
                companies: None,
                contacts_per_company: None
            }
        );
    }

    #[test]
    fn tat_goi_roi_ve_free() {
        let s = PlanState {
            plan: Plan::Enterprise,
            enabled: false,
        };
        assert_eq!(s.effective(), Plan::Free);
        assert_eq!(
            PlanState {
                plan: Plan::Pro,
                enabled: true
            }
            .effective(),
            Plan::Pro
        );
    }

    #[test]
    fn parse_va_as_str_khop() {
        for p in Plan::ALL {
            assert_eq!(Plan::parse(p.as_str()), Some(p));
        }
        assert_eq!(Plan::parse("Free"), None);
        assert_eq!(Plan::parse(""), None);
    }

    #[test]
    fn thong_diep_tieng_viet_ro() {
        let l = PlanLimit {
            kind: LimitKind::Companies,
            plan: Plan::Free,
            limit: 1,
            disabled: false,
        };
        assert_eq!(l.message(), "Gói Free chỉ được 1 công ty, nâng gói để tạo thêm.");
        let l = PlanLimit {
            kind: LimitKind::Contacts,
            plan: Plan::Free,
            limit: 50,
            disabled: true,
        };
        assert!(l.message().contains("50 khách hàng"));
        assert!(l.message().contains("đang tắt"));
        assert_eq!(l.http().status(), 403);
    }

    #[test]
    fn co_gioi_han_doc_dung_gia_tri() {
        assert_eq!(parse_limits_flag("true"), Some(true));
        assert_eq!(parse_limits_flag(" 1 "), Some(true));
        assert_eq!(parse_limits_flag(""), Some(false));
        assert_eq!(parse_limits_flag("Off"), Some(false));
        assert_eq!(parse_limits_flag("co"), None);
    }

    #[test]
    fn email_chuan_hoa() {
        assert_eq!(norm_email("  A@B.Com "), "a@b.com");
    }
}
