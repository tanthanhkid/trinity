//! Bảng toàn cục của mọi tổ chức (docs/multi-tenant.md): `orgs` (cả công tắc khoá kênh), `org_members`, `org_routes`.
//!
//! - `org_routes`: mã ngoài → tổ chức: Page Facebook, OA Zalo (webhook định tuyến theo bảng này; trigger trên
//!   `facebook_pages`/`zalo_oa_connections` giữ đồng bộ, khoá chính làm tổ chức thứ hai nhận cùng Page lỗi ngay ở DB:
//!   `TRINITY_ROUTE_TAKEN`, câu trả cho người dùng [`conflict_from_trigger`]), `state` OAuth đang mở, slug trang bán hàng.
//! - Một người dùng thuộc được nhiều tổ chức (`org_members`); đăng nhập vào tổ chức dùng gần nhất ([`Platform::default_org_for_user`]).
//!
//! Mọi truy vấn chạy trên kết nối platform ([`crate::PlatformDb`]); đọc dữ liệu nghiệp vụ của một tổ chức (slug trang bán
//! hàng) đi qua [`Db::tenant`] của đúng tổ chức đó. Không dùng macro `query!`; mọi câu có test pg (`tests/platform.rs`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};

use crate::tenant::{Db, DbError, OrgRef, PlatformDb};

/// Advisory lock (mức giao dịch) của DDL bảng hạ tầng lúc khởi động ([`ensure_platform_tables`]).
pub const PLATFORM_LOCK: i64 = 726_354_001;
/// Advisory lock của đăng ký tổ chức theo email.
pub const SIGNUP_LOCK: i32 = 726_354_002;

/// Tên tổ chức 1 khi không có `company_name`.
pub const DEFAULT_COMPANY_NAME: &str = "Công ty mặc định";

const COMPANY_CACHE_TTL: Duration = Duration::from_secs(30);
const LOCK_CACHE_TTL: Duration = Duration::from_secs(10);
const DEFAULT_LOCK_REASON: &str = "Chủ nền tảng tạm khoá kênh gửi ra ngoài";

/// Câu 409 khi email đã là tài khoản khác.
pub const EMAIL_TAKEN_TRIGGER_MESSAGE: &str = "Email này đã được dùng cho một công ty khác trên Trinity";
/// Câu 409 khi trigger ném `TRINITY_ROUTE_TAKEN`.
pub const ROUTE_TAKEN_TRIGGER_MESSAGE: &str = "Trang/kênh này đã được một công ty khác kết nối với Trinity";

/// Loại mã ngoài trong `org_routes.kind`. Dòng thuộc loại khác (vd `shopee_shop`, `lazada_seller` do mô-đun
/// connectors đã gỡ ở G06 để lại) bị xoá khi [`Platform::backfill_setting_routes`] chạy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RouteKind {
    FacebookPage,
    ZaloOa,
    OauthState,
    StoreSlug,
}

impl RouteKind {
    /// Mọi loại còn dùng, thứ tự như `ROUTE_KINDS` của `packages/prisma/src/tenant/platform.ts`. Danh sách `kind` hợp lệ
    /// của backfill suy ra từ đây, nên thêm biến thể mà quên đưa vào đây bị test `all_khop_as_str` bắt.
    pub const ALL: [Self; 4] = [Self::FacebookPage, Self::ZaloOa, Self::OauthState, Self::StoreSlug];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::FacebookPage => "facebook_page",
            Self::ZaloOa => "zalo_oa",
            Self::OauthState => "oauth_state",
            Self::StoreSlug => "store_slug",
        }
    }

    /// Câu 409 khi công ty khác đã giữ mã này (`assertRouteAvailableForCurrentCompany`, `claimCompanyRoute`).
    pub fn taken_message(self) -> &'static str {
        match self {
            Self::FacebookPage => "Trang Facebook này đã được một công ty khác kết nối với Trinity",
            Self::ZaloOa => "Zalo OA này đã được một công ty khác kết nối với Trinity",
            Self::StoreSlug => "Địa chỉ trang bán hàng này đã có công ty khác dùng — chọn địa chỉ khác",
            Self::OauthState => ROUTE_TAKEN_TRIGGER_MESSAGE,
        }
    }

    /// Loại mà [`Platform::claim_route`] nhận: mã có thể bị bỏ rơi (ngắt kết nối, đổi slug).
    fn claimable(self) -> bool {
        matches!(self, Self::StoreSlug)
    }
}

/// Lỗi của các hàm platform.
#[derive(Debug, thiserror::Error)]
pub enum PlatformError {
    /// HTTP 409 (`ConflictException`) với đúng câu này.
    #[error("{0}")]
    Conflict(&'static str),
    #[error("Loại {0:?} không nhận/nhả được bằng hàm này")]
    WrongKind(RouteKind),
    #[error(transparent)]
    Db(#[from] DbError),
}

impl From<sqlx::Error> for PlatformError {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e.into())
    }
}

/// Lỗi trigger đồng bộ ⇒ câu 409, như `mapPrismaError` của `elk-exception.filter.ts` (tìm chuỗi trong thông báo
/// lỗi). Lỗi khác ⇒ `None`. Dùng cho mọi lệnh ghi `users`, `facebook_pages`, `zalo_oa_connections` của công ty.
pub fn conflict_from_trigger(e: &sqlx::Error) -> Option<&'static str> {
    // Email là duy nhất toàn hệ thống: trùng ở `users_email_key` = tài khoản của người khác.
    if let sqlx::Error::Database(d) = e
        && d.constraint() == Some("users_email_key")
    {
        return Some(EMAIL_TAKEN_TRIGGER_MESSAGE);
    }
    let msg = match e {
        sqlx::Error::Database(d) => d.message().to_owned(),
        other => other.to_string(),
    };
    if msg.contains("TRINITY_EMAIL_TAKEN") {
        Some(EMAIL_TAKEN_TRIGGER_MESSAGE)
    } else if msg.contains("TRINITY_ROUTE_TAKEN") {
        Some(ROUTE_TAKEN_TRIGGER_MESSAGE)
    } else {
        None
    }
}

/// Một dòng `orgs`.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct CompanyRow {
    pub id: i32,
    pub name: String,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

/// Một tư cách thành viên của người dùng.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Membership {
    pub org: OrgRef,
    pub org_name: String,
    pub role: String,
    pub last_used_at: Option<DateTime<Utc>>,
}

/// Công tắc khoá kênh của một tổ chức.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ChannelLock {
    pub locked: bool,
    pub reason: Option<String>,
    pub locked_at: Option<DateTime<Utc>>,
}

/// Một dòng của [`Platform::list_channel_locks`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompanyChannelLock {
    pub id: i32,
    pub name: String,
    pub status: String,
    pub lock: ChannelLock,
}

/// `str.slice(0, n)` của JS: cắt theo đơn vị UTF-16, không cắt đôi ký tự (JS để lại nửa cặp surrogate, Postgres
/// không nhận được chuỗi đó nên mã ngoài kiểu này vốn không lưu được).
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

/// `String.prototype.trim` của JS: khoảng trắng Unicode và BOM, nhưng KHÔNG gồm U+0085 (NEL: Rust coi là khoảng
/// trắng, JS thì không).
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// Khoá của mã ngoài trong `company_routes`, chuẩn hoá ở MỘT chỗ cho nhận/nhả/tra: cắt 255 đơn vị UTF-16 như
/// `slice(0, 255)`; slug trang bán hàng viết thường (`toLowerCase`; `to_lowercase` của Rust cùng bảng Unicode).
fn route_key(kind: RouteKind, external_id: &str) -> String {
    let sliced = js_slice(external_id, 255);
    if kind == RouteKind::StoreSlug {
        sliced.to_lowercase()
    } else {
        sliced.to_owned()
    }
}

// ------------------------------------------------------------------------------------------------- Platform

struct Caches {
    companies: Mutex<HashMap<i32, (Option<CompanyRow>, Instant)>>,
    locks: Mutex<HashMap<i32, (ChannelLock, Instant)>>,
}

/// Truy cập bảng toàn cục, kèm cache (tổ chức 30 giây, khoá kênh 10 giây). Clone rẻ; tạo **một** bản mỗi tiến trình để
/// cache dùng chung.
#[derive(Clone)]
pub struct Platform {
    db: Db,
    pdb: PlatformDb,
    caches: Arc<Caches>,
}

impl std::fmt::Debug for Platform {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Platform").finish_non_exhaustive()
    }
}

fn org_ref(id: i64) -> Option<OrgRef> {
    OrgRef::new(id).ok()
}

impl Platform {
    pub fn new(db: &Db) -> Self {
        Self {
            db: db.clone(),
            pdb: db.platform(),
            caches: Arc::new(Caches {
                companies: Mutex::new(HashMap::new()),
                locks: Mutex::new(HashMap::new()),
            }),
        }
    }

    /// Mã có trước luật nhận mã: slug trang bán hàng trong cài đặt của từng tổ chức được ghi (tổ chức id nhỏ hơn thắng);
    /// mã mồ côi (tổ chức giữ không còn dùng) và loại không còn dùng bị xoá. Idempotent; tổ chức đọc không được thì bỏ qua.
    pub async fn backfill_setting_routes(&self) -> Result<(), DbError> {
        {
            let mut conn = self.pdb.acquire().await?;
            if let Err(e) = sqlx::query("DELETE FROM org_routes WHERE kind <> ALL($1::text[])")
                .bind(route_kind_names())
                .execute(&mut *conn)
                .await
            {
                tracing::warn!("platform: không dọn được route loại cũ: {e}");
            }
        }
        for org in self.list_active_companies().await? {
            let slug = match self.store_slug_of(org).await {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!("platform: không đọc được slug của tổ chức {}: {e}", org.id());
                    continue;
                }
            };
            let mut conn = self.pdb.acquire().await?;
            let k = RouteKind::StoreSlug.as_str();
            sqlx::query(
                "DELETE FROM org_routes WHERE kind = $1 AND org_id = $2 AND created_at < now() - interval '2 minutes'
                   AND external_id IS DISTINCT FROM $3",
            )
            .bind(k)
            .bind(i64::from(org.id()))
            .bind(slug.as_deref())
            .execute(&mut *conn)
            .await?;
            if let Some(slug) = slug.filter(|s| !s.is_empty()) {
                sqlx::query(
                    "INSERT INTO org_routes (kind, external_id, org_id) VALUES ($1, $2, $3) ON CONFLICT (kind, external_id) DO NOTHING",
                )
                .bind(k)
                .bind(route_key(RouteKind::StoreSlug, &slug))
                .bind(i64::from(org.id()))
                .execute(&mut *conn)
                .await?;
            }
        }
        Ok(())
    }

    /// Slug trang bán hàng trong cài đặt của tổ chức (viết thường, đã cắt khoảng trắng); không có ⇒ `None`.
    async fn store_slug_of(&self, org: OrgRef) -> Result<Option<String>, DbError> {
        let t = self.db.tenant(org).await?;
        let mut c = t.acquire().await?;
        let raw: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'online_store'")
            .fetch_optional(&mut *c)
            .await?;
        Ok(raw
            .and_then(|v| serde_json::from_str::<serde_json::Value>(&v).ok())
            .and_then(|v| {
                v.get("slug")
                    .and_then(|s| s.as_str())
                    .map(|s| js_trim(s).to_lowercase())
            })
            .filter(|s| !s.is_empty()))
    }

    // --------------------------------------------------------------------------------------------- tra cứu

    /// Một tổ chức theo id (cache 30 giây).
    pub async fn company(&self, id: i32) -> Result<Option<CompanyRow>, DbError> {
        if let Some((row, at)) = self.caches.companies.lock().ok().and_then(|m| m.get(&id).cloned())
            && at.elapsed() < COMPANY_CACHE_TTL
        {
            return Ok(row);
        }
        let mut conn = self.pdb.acquire().await?;
        let row: Option<CompanyRow> =
            sqlx::query_as("SELECT id::int AS id, name, status, created_at FROM orgs WHERE id = $1")
                .bind(i64::from(id))
                .fetch_optional(&mut *conn)
                .await?;
        if let Ok(mut m) = self.caches.companies.lock() {
            m.insert(id, (row.clone(), Instant::now()));
        }
        Ok(row)
    }

    /// Quên cache tổ chức (`None` = tất cả).
    pub fn forget_company(&self, id: Option<i32>) {
        if let Ok(mut m) = self.caches.companies.lock() {
            match id {
                Some(id) => {
                    m.remove(&id);
                }
                None => m.clear(),
            }
        }
    }

    /// Tổ chức đang hoạt động theo id; không có hoặc bị treo ⇒ `None`.
    pub async fn active_company(&self, id: i64) -> Result<Option<OrgRef>, DbError> {
        let Ok(id) = i32::try_from(id) else { return Ok(None) };
        if id < 1 {
            return Ok(None);
        }
        Ok(match self.company(id).await? {
            Some(row) if row.status == "active" => org_ref(i64::from(row.id)),
            _ => None,
        })
    }

    /// Mọi tổ chức đang hoạt động, theo id.
    pub async fn list_active_companies(&self) -> Result<Vec<OrgRef>, DbError> {
        let mut conn = self.pdb.acquire().await?;
        let rows: Vec<i64> = sqlx::query_scalar("SELECT id FROM orgs WHERE status = 'active' ORDER BY id")
            .fetch_all(&mut *conn)
            .await?;
        Ok(rows.into_iter().filter_map(org_ref).collect())
    }

    /// Tổ chức (đang hoạt động) mà người dùng đang là thành viên hoạt động (không bị khoá, chưa bị xoá khỏi tổ chức), tổ chức
    /// dùng gần nhất trước, rồi theo id.
    pub async fn memberships(&self, user_id: i32) -> Result<Vec<Membership>, DbError> {
        let mut conn = self.pdb.acquire().await?;
        type Row = (i64, String, String, Option<DateTime<Utc>>);
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT o.id, o.name, m.role, m.last_used_at FROM org_members m JOIN orgs o ON o.id = m.org_id
              WHERE m.user_id = $1 AND o.status = 'active' AND m.removed_at IS NULL AND m.status = 'active'
              ORDER BY m.last_used_at DESC NULLS LAST, o.id",
        )
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
        Ok(rows
            .into_iter()
            .filter_map(|(id, org_name, role, last_used_at)| {
                org_ref(id).map(|org| Membership {
                    org,
                    org_name,
                    role,
                    last_used_at,
                })
            })
            .collect())
    }

    /// Người dùng có đang bị quản trị KHOÁ ở một tổ chức còn hoạt động không (còn dòng thành viên, chưa rời, `status` khác `active`).
    pub async fn has_locked_membership(&self, user_id: i32) -> Result<bool, DbError> {
        let mut conn = self.pdb.acquire().await?;
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM org_members m JOIN orgs o ON o.id = m.org_id
              WHERE m.user_id = $1 AND o.status = 'active' AND m.removed_at IS NULL AND m.status <> 'active')",
        )
        .bind(user_id)
        .fetch_one(&mut *conn)
        .await?)
    }

    /// Tên công ty (còn hoạt động) mà người dùng đang bị quản trị KHOÁ, công ty dùng gần nhất trước; không bị khoá ở đâu ⇒ `None`.
    pub async fn locked_org_name(&self, user_id: i32) -> Result<Option<String>, DbError> {
        let mut conn = self.pdb.acquire().await?;
        Ok(sqlx::query_scalar(
            "SELECT o.name FROM org_members m JOIN orgs o ON o.id = m.org_id
              WHERE m.user_id = $1 AND o.status = 'active' AND m.removed_at IS NULL AND m.status <> 'active'
              ORDER BY m.last_used_at DESC NULLS LAST, o.id LIMIT 1",
        )
        .bind(user_id)
        .fetch_optional(&mut *conn)
        .await?)
    }

    /// Tổ chức đăng nhập mặc định của người dùng: tổ chức dùng gần nhất.
    pub async fn default_org_for_user(&self, user_id: i32) -> Result<Option<OrgRef>, DbError> {
        Ok(self.memberships(user_id).await?.first().map(|m| m.org))
    }

    /// Người dùng (id) theo email, không phân biệt hoa thường; không có ⇒ `None`.
    pub async fn user_id_by_email(&self, email: &str) -> Result<Option<i32>, DbError> {
        let mut conn = self.pdb.acquire().await?;
        Ok(
            sqlx::query_scalar("SELECT id FROM users WHERE lower(email) = lower($1) ORDER BY id LIMIT 1")
                .bind(js_trim(email))
                .fetch_optional(&mut *conn)
                .await?,
        )
    }

    /// Tổ chức đăng nhập mặc định theo email: người dùng có tài khoản thì tổ chức dùng gần nhất của họ; email lạ ⇒ `None`.
    pub async fn company_for_email(&self, email: &str) -> Result<Option<i32>, DbError> {
        let Some(user) = self.user_id_by_email(email).await? else {
            return Ok(None);
        };
        if let Some(o) = self.default_org_for_user(user).await? {
            return Ok(Some(o.id()));
        }
        // Không còn tổ chức hoạt động nào: lấy tổ chức gần nhất còn dòng thành viên (đã rời / bị khoá) để đăng nhập báo đúng
        // tình trạng; không có dòng nào thì `None` (như email lạ).
        let mut conn = self.pdb.acquire().await?;
        Ok(sqlx::query_scalar(
            "SELECT o.id::int FROM org_members m JOIN orgs o ON o.id = m.org_id
              WHERE m.user_id = $1 AND o.status = 'active'
              ORDER BY (m.removed_at IS NULL) DESC, m.last_used_at DESC NULLS LAST, o.id LIMIT 1",
        )
        .bind(user)
        .fetch_optional(&mut *conn)
        .await?)
    }

    /// Ghi lúc người dùng vào tổ chức (đăng nhập, đổi tổ chức): tổ chức này thành mặc định lần sau.
    pub async fn touch_membership(&self, org: OrgRef, user_id: i32) -> Result<(), DbError> {
        let mut conn = self.pdb.acquire().await?;
        sqlx::query("UPDATE org_members SET last_used_at = now() WHERE org_id = $1 AND user_id = $2")
            .bind(i64::from(org.id()))
            .bind(user_id)
            .execute(&mut *conn)
            .await?;
        Ok(())
    }

    /// Tổ chức giữ mã ngoài (webhook Page/OA, callback OAuth…).
    pub async fn company_for_route(&self, kind: RouteKind, external_id: &str) -> Result<Option<i32>, DbError> {
        let mut conn = self.pdb.acquire().await?;
        let id: Option<i64> = sqlx::query_scalar("SELECT org_id FROM org_routes WHERE kind = $1 AND external_id = $2")
            .bind(kind.as_str())
            .bind(external_id)
            .fetch_optional(&mut *conn)
            .await?;
        Ok(id.and_then(|i| i32::try_from(i).ok()))
    }

    /// Kiểm trước khi tạo người dùng trong tổ chức `current`: email đã là tài khoản khác không thuộc tổ chức này ⇒ 409
    /// (thêm người đã có tài khoản vào tổ chức đi qua lời mời).
    pub async fn assert_email_available(&self, email: &str, current: OrgRef) -> Result<(), PlatformError> {
        let Some(user) = self.user_id_by_email(email).await? else {
            return Ok(());
        };
        let mut conn = self.pdb.acquire().await?;
        let member: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2)")
                .bind(i64::from(current.id()))
                .bind(user)
                .fetch_one(&mut *conn)
                .await
                .map_err(DbError::from)?;
        if member {
            Ok(())
        } else {
            Err(PlatformError::Conflict(EMAIL_TAKEN_TRIGGER_MESSAGE))
        }
    }

    /// Kiểm trước khi kết nối Page Facebook / OA Zalo: một Page/OA một tổ chức.
    pub async fn assert_route_available(
        &self,
        kind: RouteKind,
        external_id: &str,
        current: OrgRef,
    ) -> Result<(), PlatformError> {
        if !matches!(kind, RouteKind::FacebookPage | RouteKind::ZaloOa) {
            return Err(PlatformError::WrongKind(kind));
        }
        match self.company_for_route(kind, external_id).await? {
            Some(owner) if owner != current.id() => Err(PlatformError::Conflict(kind.taken_message())),
            _ => Ok(()),
        }
    }

    /// Luồng kết nối OAuth: nhà cung cấp gọi lại callback công khai chỉ với `state`; nhớ tổ chức mở luồng để callback
    /// chạy đúng tổ chức. Xoá luôn `state` cũ hơn một ngày.
    pub async fn remember_oauth_state(&self, state: &str, current: OrgRef) -> Result<(), DbError> {
        if state.is_empty() {
            return Ok(());
        }
        let mut conn = self.pdb.acquire().await?;
        sqlx::query(
            "INSERT INTO org_routes (kind, external_id, org_id) VALUES ('oauth_state', $1, $2)
             ON CONFLICT (kind, external_id) DO NOTHING",
        )
        .bind(route_key(RouteKind::OauthState, state))
        .bind(i64::from(current.id()))
        .execute(&mut *conn)
        .await?;
        sqlx::query("DELETE FROM org_routes WHERE kind = 'oauth_state' AND created_at < now() - interval '1 day'")
            .execute(&mut *conn)
            .await?;
        Ok(())
    }

    /// Tổ chức đã mở luồng OAuth có `state` này.
    pub async fn company_for_oauth_state(&self, state: &str) -> Result<Option<i32>, DbError> {
        if state.is_empty() {
            return Ok(None);
        }
        self.company_for_route(RouteKind::OauthState, &route_key(RouteKind::OauthState, state))
            .await
    }

    /// Nhận mã ngoài (slug trang bán hàng) cho tổ chức hiện tại; tổ chức đầu tiên thắng. Nhận lại mã của mình thì không
    /// làm gì. Mã của tổ chức khác mà tổ chức đó không còn dùng (mồ côi, nhận quá 2 phút) thì chuyển sang.
    pub async fn claim_route(&self, kind: RouteKind, external_id: &str, current: OrgRef) -> Result<(), PlatformError> {
        if !kind.claimable() {
            return Err(PlatformError::WrongKind(kind));
        }
        if external_id.is_empty() {
            return Ok(());
        }
        let id = route_key(kind, external_id);
        let me = current.id();
        {
            let mut conn = self.pdb.acquire().await?;
            sqlx::query(
                "INSERT INTO org_routes (kind, external_id, org_id) VALUES ($1, $2, $3)
                 ON CONFLICT (kind, external_id) DO NOTHING",
            )
            .bind(kind.as_str())
            .bind(&id)
            .bind(i64::from(me))
            .execute(&mut *conn)
            .await?;
        }
        let mut owner = self.company_for_route(kind, &id).await?;
        if let Some(holder) = owner.filter(|&o| o != me)
            && !self.holder_still_uses_route(holder, &id).await?
        {
            // Bên giữ không còn trang bán hàng nào dùng mã này: mã mồ côi. Nguyên tử: chỉ khi vẫn của bên giữ và không vừa
            // được nhận trong 2 phút (nhận trước khi lưu dòng trang bán hàng).
            let mut conn = self.pdb.acquire().await?;
            sqlx::query(
                "UPDATE org_routes SET org_id = $4, created_at = now() WHERE kind = $1 AND external_id = $2 AND org_id = $3
                   AND created_at < now() - interval '2 minutes'",
            )
            .bind(kind.as_str())
            .bind(&id)
            .bind(i64::from(holder))
            .bind(i64::from(me))
            .execute(&mut *conn)
            .await?;
            drop(conn);
            owner = self.company_for_route(kind, &id).await?;
        }
        match owner {
            Some(o) if o != me => Err(PlatformError::Conflict(kind.taken_message())),
            _ => Ok(()),
        }
    }

    /// Đúng trừ khi tổ chức giữ đã mất hoặc chắc chắn không còn trang bán hàng dùng mã này. Không đọc được tính là "còn
    /// dùng": không bao giờ chiếm mã khi còn nghi.
    async fn holder_still_uses_route(&self, holder: i32, id: &str) -> Result<bool, DbError> {
        let Some(org) = self.active_company(i64::from(holder)).await? else {
            return Ok(false);
        };
        Ok(match self.store_slug_of(org).await {
            Ok(slug) => slug.as_deref() == Some(id),
            Err(_) => true,
        })
    }

    /// Nhả mã tổ chức hiện tại đang giữ (đổi slug, ngắt gian hàng). Không bao giờ đụng mã của tổ chức khác.
    pub async fn release_route(
        &self,
        kind: RouteKind,
        external_id: &str,
        current: OrgRef,
    ) -> Result<(), PlatformError> {
        if !kind.claimable() {
            return Err(PlatformError::WrongKind(kind));
        }
        if external_id.is_empty() {
            return Ok(());
        }
        let mut conn = self.pdb.acquire().await?;
        sqlx::query("DELETE FROM org_routes WHERE kind = $1 AND external_id = $2 AND org_id = $3")
            .bind(kind.as_str())
            .bind(route_key(kind, external_id))
            .bind(i64::from(current.id()))
            .execute(&mut *conn)
            .await?;
        Ok(())
    }

    // --------------------------------------------------------------------------------------------- khoá kênh

    /// Công tắc khoá kênh của một tổ chức (cache 10 giây).
    pub async fn channel_lock(&self, company_id: i32) -> Result<ChannelLock, DbError> {
        if let Some((v, at)) = self.caches.locks.lock().ok().and_then(|m| m.get(&company_id).cloned())
            && at.elapsed() < LOCK_CACHE_TTL
        {
            return Ok(v);
        }
        let mut conn = self.pdb.acquire().await?;
        let row: Option<(bool, Option<String>, Option<DateTime<Utc>>)> =
            sqlx::query_as("SELECT channels_locked, channels_lock_reason, channels_locked_at FROM orgs WHERE id = $1")
                .bind(i64::from(company_id))
                .fetch_optional(&mut *conn)
                .await?;
        let v = row.map_or_else(ChannelLock::default, |(locked, reason, locked_at)| ChannelLock {
            locked,
            reason,
            locked_at,
        });
        if let Ok(mut m) = self.caches.locks.lock() {
            m.insert(company_id, (v.clone(), Instant::now()));
        }
        Ok(v)
    }

    /// Khoá/mở kênh gửi ra ngoài của một tổ chức (chủ nền tảng; CLI `channel-lock`). `false` nếu không có tổ chức.
    pub async fn set_channel_lock(
        &self,
        company_id: i32,
        locked: bool,
        reason: Option<&str>,
    ) -> Result<bool, PlatformError> {
        let reason = locked.then(|| {
            let r = reason
                .map(js_trim)
                .filter(|r| !r.is_empty())
                .unwrap_or(DEFAULT_LOCK_REASON);
            js_slice(r, 500).to_owned()
        });
        let mut conn = self.pdb.acquire().await?;
        let n = sqlx::query(
            "UPDATE orgs
                SET channels_locked = $2,
                    channels_lock_reason = $3,
                    channels_locked_at = CASE WHEN $2 THEN now() ELSE NULL END,
                    updated_at = now()
              WHERE id = $1",
        )
        .bind(i64::from(company_id))
        .bind(locked)
        .bind(reason)
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if let Ok(mut m) = self.caches.locks.lock() {
            m.remove(&company_id);
        }
        Ok(n > 0)
    }

    /// Mọi tổ chức kèm trạng thái khoá kênh (CLI).
    pub async fn list_channel_locks(&self) -> Result<Vec<CompanyChannelLock>, DbError> {
        let mut conn = self.pdb.acquire().await?;
        type Row = (i64, String, String, bool, Option<String>, Option<DateTime<Utc>>);
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT id, name, status, channels_locked, channels_lock_reason, channels_locked_at FROM orgs ORDER BY id",
        )
        .fetch_all(&mut *conn)
        .await?;
        Ok(rows
            .into_iter()
            .filter_map(|(id, name, status, locked, reason, locked_at)| {
                Some(CompanyChannelLock {
                    id: i32::try_from(id).ok()?,
                    name,
                    status,
                    lock: ChannelLock {
                        locked,
                        reason,
                        locked_at,
                    },
                })
            })
            .collect())
    }
}

/// Tạo bảng hạ tầng dùng chung trong schema `platform` (hàng đợi việc, lượt job, tệp xuất: không phải dữ liệu tổ chức,
/// không có RLS, mỗi dòng mang `company_id`) bằng pool chủ, rồi cấp quyền cho role ứng dụng. `ddl` phải idempotent
/// (`IF NOT EXISTS`). Nhiều tiến trình boot cùng lúc xếp hàng trên [`PLATFORM_LOCK`].
pub async fn ensure_platform_tables(db: &Db, ddl: &[&str]) -> Result<(), DbError> {
    let mut tx = db.owner_pool().begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(PLATFORM_LOCK)
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql("CREATE SCHEMA IF NOT EXISTS platform")
        .execute(&mut *tx)
        .await?;
    for stmt in ddl {
        sqlx::raw_sql(sqlx::AssertSqlSafe((*stmt).to_owned()))
            .execute(&mut *tx)
            .await?;
    }
    if let Some(role) = db.app_grantee() {
        let q = format!("\"{}\"", crate::valid_role(role)?);
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "GRANT USAGE ON SCHEMA platform TO {q};
             GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA platform TO {q};
             GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA platform TO {q};"
        )))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Các giá trị `kind` còn dùng, suy từ [`RouteKind::ALL`].
fn route_kind_names() -> Vec<&'static str> {
    RouteKind::ALL.iter().map(|k| k.as_str()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `RouteKind::ALL` không trùng, đủ bốn biến thể (thêm biến thể thì sửa số này), tên suy ra đúng bốn giá trị của
    /// `ROUTE_KINDS` bên TS.
    #[test]
    fn all_khop_as_str() {
        assert_eq!(RouteKind::ALL.len(), 4);
        assert_eq!(
            route_kind_names(),
            ["facebook_page", "zalo_oa", "oauth_state", "store_slug"]
        );
        let uniq: std::collections::HashSet<_> = RouteKind::ALL.iter().collect();
        assert_eq!(uniq.len(), RouteKind::ALL.len());
    }

    #[test]
    fn cat_chuoi_nhu_js() {
        assert_eq!(js_slice("abc", 2), "ab");
        assert_eq!(js_slice("abc", 5), "abc");
        // "đ" là 1 đơn vị UTF-16 (2 byte UTF-8); emoji là 2 đơn vị.
        assert_eq!(js_slice("đđđ", 2), "đđ");
        assert_eq!(js_slice("a😀b", 2), "a");
        assert_eq!(js_slice("a😀b", 3), "a😀");
        assert_eq!(js_trim("\u{feff} a b \n"), "a b");
        assert_eq!(js_trim("\u{85}a\u{85}"), "\u{85}a\u{85}");
        assert_eq!(js_trim("\u{a0}\u{2028}a\u{3000}"), "a");
        assert_eq!(route_key(RouteKind::StoreSlug, "Shop-Đ"), "shop-đ");
        assert_eq!(route_key(RouteKind::ZaloOa, "Shop-A"), "Shop-A");
    }

    #[test]
    fn cau_loi_dung_nguyen_van() {
        assert_eq!(
            RouteKind::FacebookPage.taken_message(),
            "Trang Facebook này đã được một công ty khác kết nối với Trinity"
        );
        let e = sqlx::Error::Protocol("TRINITY_EMAIL_TAKEN: a@b.c already belongs to another company".into());
        assert_eq!(conflict_from_trigger(&e), Some(EMAIL_TAKEN_TRIGGER_MESSAGE));
        let e = sqlx::Error::Protocol("TRINITY_ROUTE_TAKEN: zalo_oa 1 is connected to another company".into());
        assert_eq!(conflict_from_trigger(&e), Some(ROUTE_TAKEN_TRIGGER_MESSAGE));
        assert_eq!(conflict_from_trigger(&sqlx::Error::RowNotFound), None);
    }
}
