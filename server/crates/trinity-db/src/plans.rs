//! Gói dịch vụ theo người dùng (email) và hạn mức (docs/goi-dich-vu.md).
//!
//! | Gói | Công ty mỗi chủ | Khách hàng mỗi công ty |
//! |---|---|---|
//! | `free` | 1 | 50 |
//! | `pro` | 3 | 5000 |
//! | `enterprise` | không giới hạn | không giới hạn |
//!
//! Gói nằm ở bảng `user_plans` (khoá = email viết thường). Không có dòng = `free`; `enabled = false` hoặc `plan_expires_at` đã qua
//! = rơi về `free`. Gói THỰC TẾ của một tổ chức ([`org_plan`]) là ghi đè `settings.org_plan` (nếu có và khác `mac_dinh`) hoặc gói
//! của CHỦ SỞ HỮU của nó (`org_members.role = 'owner'`). Bảng hạn mức duy nhất là [`Plan::limits`] (docs/chinh-sach-goi.md §2). Mọi module cần kiểm hạn mức gọi các hàm ở đây
//! ([`check_can_create_org`], [`contact_limit_hit`]) để thông điệp và cách đếm chỉ có một chỗ.
//!
//! Hạn mức kiểm bằng `COUNT` trước khi ghi, không khoá bảng: hai request cùng lúc sát trần có thể vượt vài bản ghi (với công ty
//! mới thì [`check_can_create_org`] chạy trong giao dịch giữ khoá advisory theo chủ nên không vượt).

use std::sync::atomic::{AtomicU8, Ordering};

use chrono::{DateTime, Utc};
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

/// Hạn mức kênh gửi ra ngoài theo công ty (tin hàng loạt, người nhận, bài đăng, trả lời bình luận tự động).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChannelLimits {
    pub bulk_messages_per_day: u32,
    pub recipients_per_campaign: u32,
    pub posts_per_day: u32,
    pub auto_comment_replies_per_hour: u32,
}

/// Hạn mức của một gói; `None` = không giới hạn. Đây là bảng gói DUY NHẤT của mã nguồn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub companies: Option<i64>,
    pub contacts_per_company: Option<i64>,
    /// Người dùng mỗi công ty, tính cả lời mời đang chờ.
    pub users_per_company: Option<i64>,
    pub channel: ChannelLimits,
}

/// Tính năng gắn gói: gói Free không có (cấu hình và dữ liệu giữ nguyên, nâng gói là bật lại).
pub const FREE_LOCKED_FEATURES: [&str; 4] = ["ai_briefing", "lead_scoring", "stale_reminders", "online_store"];

const fn channel(a: u32, b: u32, c: u32, d: u32) -> ChannelLimits {
    ChannelLimits {
        bulk_messages_per_day: a,
        recipients_per_campaign: b,
        posts_per_day: c,
        auto_comment_replies_per_hour: d,
    }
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
                users_per_company: Some(3),
                channel: channel(50, 50, 3, 20),
            },
            Self::Pro => Limits {
                companies: Some(3),
                contacts_per_company: Some(5000),
                users_per_company: Some(30),
                channel: channel(1000, 1000, 40, 200),
            },
            Self::Enterprise => Limits {
                companies: None,
                contacts_per_company: None,
                users_per_company: None,
                channel: channel(5000, 2000, 200, 1000),
            },
        }
    }

    /// Gói có tính năng gắn gói `key` không (khoá không gắn gói ⇒ luôn có).
    pub fn has_feature(self, key: &str) -> bool {
        self != Self::Free || !FREE_LOCKED_FEATURES.contains(&key)
    }
}

/// Gói thực tế đã quyết (một bậc [`Plan`] hoặc `custom` = hợp đồng riêng, hạn mức như Enterprise).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tier {
    pub plan: Plan,
    pub custom: bool,
}

impl Tier {
    pub const FREE: Self = Self {
        plan: Plan::Free,
        custom: false,
    };
    pub const ENTERPRISE: Self = Self {
        plan: Plan::Enterprise,
        custom: false,
    };

    pub fn as_str(self) -> &'static str {
        if self.custom { "custom" } else { self.plan.as_str() }
    }

    pub fn label(self) -> &'static str {
        if self.custom { "Tuỳ biến" } else { self.plan.label() }
    }

    pub fn limits(self) -> Limits {
        self.plan.limits()
    }
}

/// Ghi đè gói theo công ty (`settings.org_plan`) đọc ra: `None` = không ghi đè (thiếu, rỗng, `mac_dinh` hoặc rác). Chấp nhận `free` /
/// `pro` / `enterprise` / `custom`; khoá gói bán cũ được quy về bậc gần nhất (kết nối, trợ lý giám đốc ⇒ Free; kinh doanh ⇒ Pro;
/// vận hành ⇒ Enterprise).
pub fn parse_override(raw: &str) -> Option<Tier> {
    let plan = |plan| Some(Tier { plan, custom: false });
    match raw.trim() {
        "free" | "ket_noi" | "tro_ly_giam_doc" => plan(Plan::Free),
        "pro" | "tro_ly_kinh_doanh" => plan(Plan::Pro),
        "enterprise" | "tro_ly_van_hanh" => plan(Plan::Enterprise),
        "custom" => Some(Tier {
            plan: Plan::Enterprise,
            custom: true,
        }),
        _ => None,
    }
}

/// Gói ghi trong `user_plans` kèm cờ bật/tắt và hạn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlanState {
    pub plan: Plan,
    pub enabled: bool,
    /// `None` = không hạn.
    pub expires_at: Option<DateTime<Utc>>,
    /// `expires_at` đã qua (do DB tính bằng `now()`).
    pub expired: bool,
}

impl PlanState {
    /// Người chưa có dòng: gói Free, đang bật.
    pub const FREE: Self = Self::new(Plan::Free, true);

    pub const fn new(plan: Plan, enabled: bool) -> Self {
        Self {
            plan,
            enabled,
            expires_at: None,
            expired: false,
        }
    }

    /// Gói còn hiệu lực: đang bật và chưa hết hạn.
    pub fn active(self) -> bool {
        self.enabled && !self.expired
    }

    /// Gói thực sự áp dụng: tắt hoặc hết hạn ⇒ rơi về Free.
    pub fn effective(self) -> Plan {
        if self.active() { self.plan } else { Plan::Free }
    }

    /// Gói dùng để TÍNH hạn mức: công tắc [`limits_enabled`] tắt ⇒ mọi người như Enterprise.
    pub fn for_limits(self) -> Plan {
        if limits_enabled() {
            self.effective()
        } else {
            Plan::Enterprise
        }
    }

    /// Gói đã đặt nhưng không còn hiệu lực (để báo "đang tính như Free").
    pub fn lapsed(self) -> bool {
        !self.active() && self.plan != Plan::Free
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
            " (gói của chủ sở hữu đang tắt hoặc đã hết hạn nên tính như Free)"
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

type PlanRow = (String, bool, Option<DateTime<Utc>>, bool);
/// Chủ sở hữu kèm dòng gói (có thể thiếu): email, gói, bật, hạn, đã hết hạn.
type OwnerRow = (
    String,
    Option<String>,
    Option<bool>,
    Option<DateTime<Utc>>,
    Option<bool>,
);

const PLAN_COLS: &str =
    "p.plan, p.enabled, p.plan_expires_at, (p.plan_expires_at IS NOT NULL AND p.plan_expires_at <= now())";

fn state_of_row(row: Option<PlanRow>) -> PlanState {
    row.and_then(|(p, enabled, expires_at, expired)| {
        Plan::parse(&p).map(|plan| PlanState {
            plan,
            enabled,
            expires_at,
            expired,
        })
    })
    .unwrap_or(PlanState::FREE)
}

/// Gói của một email (không có dòng ⇒ [`PlanState::FREE`]). Một câu SQL, chạy được trên kết nối tổ chức (chỉ thấy người cùng
/// tổ chức) lẫn kết nối platform (thấy tất cả).
pub async fn plan_of_email(conn: &mut PgConnection, email: &str) -> Result<PlanState, sqlx::Error> {
    let row: Option<PlanRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {PLAN_COLS} FROM user_plans p WHERE p.email = lower(btrim($1))"
    )))
    .bind(email)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(state_of_row(row))
}

/// Gói của chủ sở hữu tổ chức của phiên (`app.org_id`) và email của họ. Tổ chức không có chủ ⇒ Free, không email.
pub async fn owner_plan(conn: &mut PgConnection) -> Result<(Option<String>, PlanState), sqlx::Error> {
    let row: Option<OwnerRow> = sqlx::query_as(
        "SELECT u.email, p.plan, p.enabled, p.plan_expires_at,
                (p.plan_expires_at IS NOT NULL AND p.plan_expires_at <= now())
           FROM org_members m
           JOIN users u ON u.id = m.user_id
           LEFT JOIN user_plans p ON p.email = lower(btrim(u.email))
          WHERE m.org_id = trinity_org_id() AND m.role = 'owner'
          ORDER BY m.joined_at LIMIT 1",
    )
    .fetch_optional(&mut *conn)
    .await?;
    Ok(match row {
        None => (None, PlanState::FREE),
        Some((email, plan, enabled, expires_at, expired)) => {
            let state = plan
                .as_deref()
                .and_then(Plan::parse)
                .map_or(PlanState::FREE, |plan| PlanState {
                    plan,
                    enabled: enabled.unwrap_or(true),
                    expires_at,
                    expired: expired.unwrap_or(false),
                });
            (Some(email), state)
        }
    })
}

/// Gói thực tế đến từ đâu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanSource {
    /// Gói của chủ sở hữu công ty.
    Owner,
    /// Ghi đè theo công ty (`settings.org_plan`), kể cả công ty 1 không có dòng (`custom`).
    Override,
}

impl PlanSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Override => "override",
        }
    }
}

/// Gói thực tế của một công ty (docs/chinh-sach-goi.md §1, §3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrgPlan {
    /// Gói theo dòng gói/ghi đè, CHƯA xét công tắc [`limits_enabled`] (xem [`OrgPlan::for_limits`]).
    pub tier: Tier,
    pub source: PlanSource,
    pub owner_email: Option<String>,
    /// Gói ghi của chủ (kể cả khi bị ghi đè hoặc hết hạn), để báo cho chủ/quản trị.
    pub owner: PlanState,
}

impl OrgPlan {
    /// Gói dùng để TÍNH hạn mức người dùng/tính năng/kênh: công tắc [`limits_enabled`] tắt ⇒ Enterprise.
    pub fn for_limits(&self) -> Tier {
        if limits_enabled() { self.tier } else { Tier::ENTERPRISE }
    }

    /// Hạn của gói áp dụng (chỉ có khi theo gói chủ).
    pub fn expires_at(&self) -> Option<DateTime<Utc>> {
        (self.source == PlanSource::Owner)
            .then_some(self.owner.expires_at)
            .flatten()
    }

    /// Số người dùng tối đa mỗi công ty (`None` = không giới hạn). MỘT hàm duy nhất cho mọi chỗ kiểm chỗ.
    pub fn max_users(&self) -> Option<i64> {
        self.for_limits().limits().users_per_company
    }

    /// Gói có tính năng gắn gói `key` không.
    pub fn has_feature(&self, key: &str) -> bool {
        self.for_limits().plan.has_feature(key)
    }

    /// Gói của chủ đã đặt nhưng không còn hiệu lực (chỉ khi theo gói chủ).
    pub fn lapsed(&self) -> bool {
        self.source == PlanSource::Owner && self.owner.lapsed()
    }
}

/// Gói thực tế của tổ chức của phiên: ghi đè `org_plan` (nếu có và khác `mac_dinh`) hoặc gói của chủ sở hữu. Tổ chức 1 không có
/// dòng ghi đè giữ `custom` như trước. Chạy trên kết nối tổ chức.
pub async fn org_plan(conn: &mut PgConnection) -> Result<OrgPlan, sqlx::Error> {
    let (org_id, raw): (Option<i64>, Option<String>) =
        sqlx::query_as("SELECT trinity_org_id(), (SELECT value FROM settings WHERE key = 'org_plan')")
            .fetch_one(&mut *conn)
            .await?;
    let (owner_email, owner) = owner_plan(conn).await?;
    let ov = match raw.as_deref().and_then(parse_override) {
        Some(t) => Some(t),
        None if org_id == Some(1) && raw.as_deref().map(str::trim).is_none_or(|r| r.is_empty()) => Some(Tier {
            plan: Plan::Enterprise,
            custom: true,
        }),
        None => None,
    };
    Ok(match ov {
        Some(tier) => OrgPlan {
            tier,
            source: PlanSource::Override,
            owner_email,
            owner,
        },
        None => OrgPlan {
            tier: Tier {
                plan: owner.effective(),
                custom: false,
            },
            source: PlanSource::Owner,
            owner_email,
            owner,
        },
    })
}

/// Số người dùng tối đa của tổ chức của phiên (`None` = không giới hạn): MỘT hàm cho mọi chỗ kiểm chỗ (tạo người, mở khoá, mời, nhận lời mời,
/// danh sách thành viên). Công tắc [`limits_enabled`] tắt ⇒ `None`.
pub async fn org_max_users(conn: &mut PgConnection) -> Result<Option<i64>, sqlx::Error> {
    Ok(org_plan(conn).await?.max_users())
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
    let op = org_plan(conn).await?;
    let plan = op.for_limits().plan;
    let Some(limit) = plan.limits().contacts_per_company else {
        return Ok(None);
    };
    // Đếm tối đa `limit` dòng: nhanh kể cả công ty có hàng nghìn khách.
    let n = count_contacts_capped(conn, limit).await?;
    Ok((n + add > limit).then_some(PlanLimit {
        kind: LimitKind::Contacts,
        plan,
        limit,
        disabled: op.lapsed(),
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
        disabled: state.lapsed(),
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

/// Ghi gói của một email (tạo hoặc đổi), KHÔNG đụng hạn (`plan_expires_at`). Kết nối platform. Trả gói TRƯỚC khi đổi (`None` = chưa có dòng).
pub async fn set_plan(
    conn: &mut PgConnection,
    email: &str,
    plan: Plan,
    enabled: bool,
    updated_by: &str,
) -> Result<Option<PlanState>, sqlx::Error> {
    let before = lock_plan_row(conn, email).await?;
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
    Ok(before)
}

async fn lock_plan_row(conn: &mut PgConnection, email: &str) -> Result<Option<PlanState>, sqlx::Error> {
    let row: Option<PlanRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {PLAN_COLS} FROM user_plans p WHERE p.email = lower(btrim($1)) FOR UPDATE"
    )))
    .bind(email)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.map(|r| state_of_row(Some(r))))
}

/// Đặt (`Some`) hoặc xoá (`None`) hạn gói của một email. Người chưa có dòng được tạo dòng Free trước. Kết nối platform. Trả gói
/// SAU khi đổi.
pub async fn set_expiry(
    conn: &mut PgConnection,
    email: &str,
    expires_at: Option<DateTime<Utc>>,
    updated_by: &str,
) -> Result<PlanState, sqlx::Error> {
    sqlx::query(
        "INSERT INTO user_plans (email, plan, enabled, plan_expires_at, updated_by) VALUES (lower(btrim($1)), 'free', true, $2, $3)
         ON CONFLICT (email) DO UPDATE SET plan_expires_at = EXCLUDED.plan_expires_at, updated_at = now(),
                                           updated_by = EXCLUDED.updated_by",
    )
    .bind(email)
    .bind(expires_at)
    .bind(updated_by)
    .execute(&mut *conn)
    .await?;
    plan_of_email(conn, email).await
}

/// Ghi một dòng nhật ký của quản trị nền tảng (`platform_admin_audit`). Kết nối platform; `admin` là người/hệ thống gây ra thay đổi.
/// `action`: `user_plan` (đổi gói/bật tắt), `user_expiry` (đặt/xoá hạn), `org_plan` (ghi đè gói công ty), `email_change`. `detail` là
/// JSON tự do cho chi tiết không nằm trong các cột gói.
#[derive(Debug, Clone, Default)]
pub struct AuditEntry<'a> {
    pub action: &'a str,
    pub admin: &'a str,
    pub target_email: Option<&'a str>,
    pub target_org_id: Option<i64>,
    pub old_plan: Option<&'a str>,
    pub new_plan: Option<&'a str>,
    pub old_enabled: Option<bool>,
    pub new_enabled: Option<bool>,
    pub detail: Option<serde_json::Value>,
}

pub async fn record_audit(conn: &mut PgConnection, e: AuditEntry<'_>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO platform_admin_audit
            (action, admin_email, target_email, target_org_id, old_plan, new_plan, old_enabled, new_enabled, detail)
         VALUES ($1, $2, lower(btrim($3)), $4, $5, $6, $7, $8, $9)",
    )
    .bind(e.action)
    .bind(e.admin)
    .bind(e.target_email)
    .bind(e.target_org_id)
    .bind(e.old_plan)
    .bind(e.new_plan)
    .bind(e.old_enabled)
    .bind(e.new_enabled)
    .bind(e.detail)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Ghi nguyên một dòng gói (gói, bật/tắt, hạn) cho một email.
async fn put_state(conn: &mut PgConnection, email: &str, s: PlanState, by: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO user_plans (email, plan, enabled, plan_expires_at, updated_by) VALUES (lower(btrim($1)), $2, $3, $4, $5)
         ON CONFLICT (email) DO UPDATE SET plan = EXCLUDED.plan, enabled = EXCLUDED.enabled,
                plan_expires_at = EXCLUDED.plan_expires_at, updated_at = now(), updated_by = EXCLUDED.updated_by",
    )
    .bind(email)
    .bind(s.plan.as_str())
    .bind(s.enabled)
    .bind(s.expires_at)
    .bind(by)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Người dùng ĐỔI EMAIL ⇒ gói đi theo người (khoá `user_plans` là email): so gói hiện có của email cũ (không dòng ⇒ Free) với dòng
/// sẵn có của email mới và GIỮ GÓI CAO HƠN (so gói đang hiệu lực; bằng nhau thì theo người dùng), bỏ dòng email cũ nếu không còn
/// tài khoản nào dùng nó, ghi nhật ký. Gọi SAU câu `UPDATE users SET email`, CÙNG giao dịch platform.
pub async fn move_plan_on_email_change(
    conn: &mut PgConnection,
    old_email: &str,
    new_email: &str,
    changed_by: &str,
) -> Result<(), sqlx::Error> {
    let mine = plan_of_email(conn, old_email).await?;
    let prior = lock_plan_row(conn, new_email).await?;
    let (kept, from_prior) = match prior {
        Some(p) if p.effective().rank() > mine.effective().rank() => (p, true),
        _ => (mine, false),
    };
    if !from_prior {
        put_state(conn, new_email, mine, changed_by).await?;
    }
    sqlx::query(
        "DELETE FROM user_plans WHERE email = lower(btrim($1)) AND email <> lower(btrim($2))
            AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(btrim(u.email)) = lower(btrim($1)))",
    )
    .bind(old_email)
    .bind(new_email)
    .execute(&mut *conn)
    .await?;
    let before = prior.unwrap_or(PlanState::FREE);
    record_audit(
        conn,
        AuditEntry {
            action: "email_change",
            admin: &format!("{changed_by}: {} -> {}", norm_email(old_email), norm_email(new_email)),
            target_email: Some(new_email),
            old_plan: Some(before.plan.as_str()),
            new_plan: Some(kept.plan.as_str()),
            old_enabled: Some(before.enabled),
            new_enabled: Some(kept.enabled),
            detail: Some(serde_json::json!({
                "kept": if from_prior { "dong_cua_email_moi" } else { "goi_cua_nguoi_dung" },
                "user_plan": mine.plan.as_str(),
                "preset_plan": prior.map(|p| p.plan.as_str()),
            })),
            ..Default::default()
        },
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
        let f = Plan::Free.limits();
        assert_eq!(
            (f.companies, f.contacts_per_company, f.users_per_company),
            (Some(1), Some(50), Some(3))
        );
        assert_eq!(f.channel, channel(50, 50, 3, 20));
        let p = Plan::Pro.limits();
        assert_eq!(
            (p.companies, p.contacts_per_company, p.users_per_company),
            (Some(3), Some(5000), Some(30))
        );
        assert_eq!(p.channel, channel(1000, 1000, 40, 200));
        let e = Plan::Enterprise.limits();
        assert_eq!(
            (e.companies, e.contacts_per_company, e.users_per_company),
            (None, None, None)
        );
        assert_eq!(e.channel, channel(5000, 2000, 200, 1000));
    }

    #[test]
    fn tinh_nang_gan_goi() {
        for k in FREE_LOCKED_FEATURES {
            assert!(!Plan::Free.has_feature(k), "{k}");
            assert!(Plan::Pro.has_feature(k) && Plan::Enterprise.has_feature(k));
        }
        assert!(Plan::Free.has_feature("zalo_oa") && Plan::Free.has_feature("facebook_page"));
    }

    #[test]
    fn ghi_de_doc_dung() {
        assert_eq!(parse_override("mac_dinh"), None);
        assert_eq!(parse_override(""), None);
        assert_eq!(
            parse_override(" pro "),
            Some(Tier {
                plan: Plan::Pro,
                custom: false
            })
        );
        assert_eq!(parse_override("ket_noi").map(|t| t.plan), Some(Plan::Free));
        let c = parse_override("custom").unwrap();
        assert!(c.custom && c.plan == Plan::Enterprise && c.as_str() == "custom");
    }

    #[test]
    fn het_han_roi_ve_free() {
        let mut s = PlanState::new(Plan::Pro, true);
        s.expired = true;
        assert_eq!(s.effective(), Plan::Free);
        assert!(s.lapsed());
    }

    #[test]
    fn tat_goi_roi_ve_free() {
        let s = PlanState::new(Plan::Enterprise, false);
        assert_eq!(s.effective(), Plan::Free);
        assert_eq!(PlanState::new(Plan::Pro, true).effective(), Plan::Pro);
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
