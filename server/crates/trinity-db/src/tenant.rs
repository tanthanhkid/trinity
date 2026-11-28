//! Pool dùng chung và kết nối gắn tổ chức (org) bằng biến phiên `app.org_id` + Row Level Security (docs/multi-tenant.md).
//!
//! - Mọi tổ chức dùng chung bảng trong schema `public`; bảng nghiệp vụ có cột `org_id` và policy RLS
//!   `org_id = current_setting('app.org_id')::bigint` (ENABLE + FORCE). Kết nối chưa đặt `app.org_id` mà đụng bảng nghiệp vụ
//!   thì lỗi (fail-closed, như `MissingCompanyContextError` cũ).
//! - Pool ứng dụng mở phiên với `role` = role ứng dụng ([`DbConfig::app_role`], mặc định `trinity_app`: không phải chủ
//!   bảng, không BYPASSRLS; `trinity migrate` tạo và cấp quyền), `search_path=public`, `TimeZone=UTC`, `statement_timeout`
//!   (gửi trong gói khởi động: `RESET ALL` trả về đúng các giá trị này). Pool chủ ([`Db::owner_pool`]) chỉ cho migrator/DDL.
//! - [`TenantDb`] là **handle** (rẻ, clone được), không giữ kết nối: lấy [`TenantConn`]/[`TenantTx`] theo từng nhóm truy
//!   vấn rồi trả ngay, không giữ qua lời gọi HTTP ra ngoài (lint `cargo xtask lint`).
//! - [`TenantConn`]/[`TenantTx`] chỉ tạo được từ [`TenantDb`], mà [`TenantDb`] chỉ tạo được qua [`Db::tenant`] với một
//!   [`OrgRef`] đã qua cổng (tổ chức đang hoạt động, DB đã migrate): quên chọn tổ chức là lỗi biên dịch.
//! - Lấy kết nối thì luôn đặt `app.org_id` (mức phiên). [`TenantTx`] đặt **trước** `BEGIN`.
//! - [`PlatformDb`] (đăng nhập, định tuyến webhook, job liệt kê tổ chức) đặt `app.platform = on`: chỉ mở được các bảng
//!   toàn cục (`orgs`, `org_members`, `org_invitations`, `org_routes`, `users`, khoá API/token OAuth theo mã băm), bảng
//!   nghiệp vụ vẫn lỗi vì thiếu `app.org_id`.
//! - Trả kết nối về pool: `ROLLBACK` phòng giao dịch sót, `RESET ALL` (xoá `app.org_id`/`app.platform`, về giá trị gói khởi
//!   động), `pg_advisory_unlock_all()`. Lỗi ở bước này ⇒ đóng kết nối thay vì trả về pool.

use std::collections::HashMap;
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use sqlx::pool::PoolConnection;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};

/// Migration mới nhất trong thư mục Prisma lúc biên dịch binary này.
pub const LATEST_MIGRATION: &str = env!("TRINITY_LATEST_MIGRATION");

/// Role ứng dụng mặc định (`DB_APP_ROLE`).
pub const DEFAULT_APP_ROLE: &str = "trinity_app";

/// Lỗi tầng DB.
#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("Invalid organization id: {0}")]
    InvalidCompany(i64),
    #[error("Refusing to open unknown schema \"{0}\"")]
    InvalidSchema(String),
    #[error("DATABASE_URL is not set")]
    MissingUrl,
    /// URL pooler transaction-mode: biến phiên (`app.org_id`) bị chia sẻ giữa các client.
    #[error(
        "The Rust server keeps per-session state (app.org_id) and needs a direct or session-mode Postgres URL: set DIRECT_DATABASE_URL"
    )]
    PoolerUrl,
    #[error("cấu hình DB không hợp lệ: {0}")]
    Config(String),
    /// Role ứng dụng chưa có hoặc người dùng DB không chuyển sang được: chạy `trinity migrate` (tạo role, cấp quyền).
    #[error(
        "role ứng dụng \"{0}\" chưa có hoặc người dùng DB không SET ROLE sang được: chạy `trinity migrate` trước (docs/multi-tenant.md)"
    )]
    AppRoleMissing(String),
    /// Phiên ứng dụng sẽ bỏ qua RLS (superuser hoặc BYPASSRLS): từ chối chạy.
    #[error(
        "phiên DB của ứng dụng bỏ qua Row Level Security (role \"{0}\" là superuser hoặc BYPASSRLS): đặt DB_APP_ROLE"
    )]
    RlsBypassed(String),
    #[error("không có tổ chức {0}")]
    UnknownCompany(i32),
    /// Tổ chức có trong `orgs` nhưng `status` khác `active` (đang tạo, bị khoá…).
    #[error("tổ chức {company} không hoạt động (status = {status})")]
    CompanyInactive { company: i32, status: String },
    /// HTTP trả 503 kèm câu này cho tới khi migrate xong.
    #[error("Dữ liệu đang được nâng cấp (đã migrate tới {have}, cần {need}). Vui lòng thử lại sau ít phút.")]
    CompanyNotMigrated { company: i32, have: String, need: String },
    #[error(transparent)]
    Sqlx(#[from] sqlx::Error),
}

/// URL trỏ vào pooler transaction-mode (`pgbouncer=true` hoặc host `-pooler.`).
pub fn is_pooler_url(url: &str) -> bool {
    let (base, query) = url.split_once('?').unwrap_or((url, ""));
    if query.split('&').any(|p| p == "pgbouncer=true") {
        return true;
    }
    let host = base.split_once("://").map_or(base, |(_, r)| r);
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    host.split(['/', ':']).next().unwrap_or("").contains("-pooler.")
}

/// Kết quả cổng của một tổ chức được nhớ trong khoảng này (chỉ nhớ kết quả đạt): đổi `status` có hiệu lực sau tối đa
/// chừng ấy.
pub const GATE_CACHE_TTL: Duration = Duration::from_secs(10);

/// Một tổ chức (`orgs.id`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OrgRef {
    id: i32,
}

/// Tên cũ của [`OrgRef`] (thời mỗi công ty một schema); giữ để mô-đun chưa đổi tên vẫn dùng được.
pub type CompanyRef = OrgRef;

impl OrgRef {
    /// Tổ chức 1: dữ liệu có trước khi đa tổ chức.
    pub const DEFAULT: OrgRef = OrgRef { id: 1 };

    pub fn new(id: i64) -> Result<Self, DbError> {
        match i32::try_from(id) {
            Ok(id) if id >= 1 => Ok(Self { id }),
            _ => Err(DbError::InvalidCompany(id)),
        }
    }

    pub fn id(&self) -> i32 {
        self.id
    }
}

/// Cấu hình pool.
#[derive(Debug, Clone)]
pub struct DbConfig {
    pub url: String,
    /// Số kết nối tối đa (mặc định 8).
    pub pool_size: u32,
    /// Chờ kết nối rảnh tối đa (mặc định 10 giây).
    pub acquire_timeout: Duration,
    /// `statement_timeout` của mọi phiên (mặc định 30 giây; 0 = không giới hạn).
    pub statement_timeout: Duration,
    /// Role mà phiên ứng dụng chuyển sang (`DB_APP_ROLE`, mặc định [`DEFAULT_APP_ROLE`]; rỗng = dùng chính người dùng
    /// trong URL, khi URL đã là role ứng dụng).
    pub app_role: Option<String>,
    /// URL riêng của pool ứng dụng (`DATABASE_URL_APP`): một role LOGIN không phải chủ bảng, để SQL lọt vào cũng không
    /// `RESET ROLE` về chủ được. Không đặt = pool ứng dụng dùng [`Self::url`] cộng `role` = [`Self::app_role`].
    pub app_url: Option<String>,
    /// Bản migration tối thiểu DB phải có để được phục vụ (mặc định [`LATEST_MIGRATION`]).
    pub required_migration: String,
}

impl DbConfig {
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            pool_size: 8,
            acquire_timeout: Duration::from_secs(10),
            statement_timeout: Duration::from_secs(30),
            app_role: Some(DEFAULT_APP_ROLE.to_owned()),
            app_url: None,
            required_migration: LATEST_MIGRATION.to_owned(),
        }
    }

    /// Đọc env. URL: `DATABASE_URL` rồi `DIRECT_DATABASE_URL`, lấy URL đầu tiên không phải pooler (tất cả là pooler thì
    /// lỗi). `DB_POOL_SIZE`, không có mới đọc `PRISMA_CONNECTION_LIMIT`; `DB_ACQUIRE_TIMEOUT_MS` (phải > 0),
    /// `DB_STATEMENT_TIMEOUT_MS` (0 = không giới hạn); `DB_APP_ROLE`; `DATABASE_URL_APP`.
    pub fn from_env() -> Result<Self, DbError> {
        Self::from_lookup(|k| std::env::var(k).ok())
    }

    /// Như [`Self::from_env`] với nguồn biến tuỳ ý (test).
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, DbError> {
        let var = |k: &str| get(k).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let urls: Vec<String> = ["DATABASE_URL", "DIRECT_DATABASE_URL"]
            .iter()
            .filter_map(|k| var(k))
            .collect();
        if urls.is_empty() {
            return Err(DbError::MissingUrl);
        }
        let url = urls.into_iter().find(|u| !is_pooler_url(u)).ok_or(DbError::PoolerUrl)?;
        let mut cfg = Self::new(url);
        if let Some(app) = var("DATABASE_URL_APP") {
            if is_pooler_url(&app) {
                return Err(DbError::PoolerUrl);
            }
            cfg.app_url = Some(app);
            // Role LOGIN riêng: mặc định không SET ROLE thêm (DB_APP_ROLE đặt rõ thì vẫn theo).
            cfg.app_role = None;
        }
        if let Some(raw) = get("DB_APP_ROLE") {
            let role = raw.trim();
            cfg.app_role = if role.is_empty() {
                None
            } else {
                Some(valid_role(role)?.to_owned())
            };
        }
        let num = |k: &str| -> Result<Option<u64>, DbError> {
            var(k)
                .map(|v| {
                    v.parse::<u64>()
                        .map_err(|_| DbError::Config(format!("{k}={v} không phải số")))
                })
                .transpose()
        };
        let pool_size = match num("DB_POOL_SIZE")? {
            Some(n) => Some(n),
            None => num("PRISMA_CONNECTION_LIMIT")?,
        };
        if let Some(n) = pool_size {
            cfg.pool_size = u32::try_from(n.max(1)).unwrap_or(u32::MAX);
        }
        if let Some(ms) = num("DB_ACQUIRE_TIMEOUT_MS")? {
            if ms == 0 {
                return Err(DbError::Config("DB_ACQUIRE_TIMEOUT_MS phải lớn hơn 0".to_owned()));
            }
            cfg.acquire_timeout = Duration::from_millis(ms);
        }
        if let Some(ms) = num("DB_STATEMENT_TIMEOUT_MS")? {
            cfg.statement_timeout = Duration::from_millis(ms);
        }
        Ok(cfg)
    }

    /// Tuỳ chọn kết nối của pool chủ (migrator, DDL): không đổi role. Từ chối pooler transaction-mode
    /// (`pgbouncer=true`, host `-pooler.`) vì biến phiên sẽ bị chia sẻ giữa các client; bỏ tham số riêng của Prisma.
    pub fn owner_connect_options(&self) -> Result<PgConnectOptions, DbError> {
        self.options_for(&self.url)
    }

    fn options_for(&self, raw: &str) -> Result<PgConnectOptions, DbError> {
        let (base, query) = raw.split_once('?').unwrap_or((raw, ""));
        let mut kept = Vec::new();
        for pair in query.split('&').filter(|p| !p.is_empty()) {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            match k {
                "pgbouncer" if v == "true" => return Err(DbError::PoolerUrl),
                "schema"
                | "connection_limit"
                | "pool_timeout"
                | "pgbouncer"
                | "socket_timeout"
                | "statement_cache_size" => {}
                _ => kept.push(pair),
            }
        }
        let host = base.split_once("://").map_or(base, |(_, r)| r);
        let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
        let host = host.split(['/', ':']).next().unwrap_or("");
        if host.contains("-pooler.") {
            return Err(DbError::PoolerUrl);
        }
        let url = if kept.is_empty() {
            base.to_owned()
        } else {
            format!("{base}?{}", kept.join("&"))
        };
        let opts: PgConnectOptions = url.parse().map_err(|e: sqlx::Error| DbError::Config(e.to_string()))?;
        let stmt = self.statement_timeout.as_millis().to_string();
        Ok(opts.options([
            ("search_path", "public"),
            ("TimeZone", "UTC"),
            ("statement_timeout", stmt.as_str()),
        ]))
    }

    /// Tuỳ chọn kết nối của pool ứng dụng: URL [`Self::app_url`] nếu có, không thì như [`Self::owner_connect_options`];
    /// cộng `role` = [`Self::app_role`] trong gói khởi động (`RESET ALL` không bỏ được).
    pub fn connect_options(&self) -> Result<PgConnectOptions, DbError> {
        let opts = self.options_for(self.app_url.as_deref().unwrap_or(&self.url))?;
        Ok(match &self.app_role {
            Some(role) => opts.options([("role", valid_role(role)?)]),
            None => opts,
        })
    }
}

impl DbConfig {
    /// Role nhận quyền DML khi migrate: [`Self::app_role`], không có thì người dùng của [`Self::app_url`].
    pub fn app_grantee(&self) -> Result<Option<String>, DbError> {
        if let Some(r) = &self.app_role {
            return Ok(Some(r.clone()));
        }
        match &self.app_url {
            Some(u) => {
                let o: PgConnectOptions = u.parse().map_err(|e: sqlx::Error| DbError::Config(e.to_string()))?;
                Ok(Some(o.get_username().to_owned()).filter(|n| !n.is_empty()))
            }
            None => Ok(None),
        }
    }
}

/// Tên role: chỉ `[a-z_][a-z0-9_]*` (đi vào gói khởi động và lệnh `CREATE ROLE`).
pub fn valid_role(role: &str) -> Result<&str, DbError> {
    let mut b = role.bytes();
    let ok = role.len() <= 63
        && matches!(b.next(), Some(b'a'..=b'z' | b'_'))
        && b.all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'_'));
    if ok {
        Ok(role)
    } else {
        Err(DbError::Config(format!("DB_APP_ROLE \"{role}\" không hợp lệ")))
    }
}

struct Inner {
    required_migration: String,
    app_role: Option<String>,
    /// Role nhận quyền trên bảng (role ứng dụng hoặc người dùng LOGIN của `DATABASE_URL_APP`).
    grantee: Option<String>,
    /// Tổ chức đã qua cổng và lúc qua (chỉ nhớ kết quả đạt, trong [`GATE_CACHE_TTL`]).
    passed: RwLock<HashMap<i32, Instant>>,
    /// DB đã migrate tới bản cần (kiểm một lần mỗi [`GATE_CACHE_TTL`]).
    migrated: RwLock<Option<Instant>>,
}

/// Pool dùng chung. Clone rẻ.
#[derive(Clone)]
pub struct Db {
    pool: PgPool,
    owner: PgPool,
    inner: Arc<Inner>,
}

impl std::fmt::Debug for Db {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Db")
            .field("app_role", &self.inner.app_role)
            .finish_non_exhaustive()
    }
}

/// Dọn kết nối trước khi về pool. ROLLBACK chỉ khi sqlx biết kết nối còn giao dịch mở (gửi khi không có giao dịch làm
/// Postgres ghi cảnh báo mỗi lần trả kết nối, #572). RESET ALL: xoá `app.org_id`/`app.platform`, về giá trị của gói khởi
/// động (role, `search_path`, UTC, `statement_timeout`). DISCARD TEMP: bảng tạm của tổ chức trước. UNLISTEN *: kênh
/// LISTEN. Không DISCARD ALL: nó xoá cả prepared statement mà statement cache của sqlx đang giữ. Lỗi ⇒ đóng kết nối.
fn pool_options(size: u32, acquire_timeout: Duration) -> PgPoolOptions {
    PgPoolOptions::new()
        .max_connections(size)
        .acquire_timeout(acquire_timeout)
        .after_release(|conn, _meta| {
            Box::pin(async move {
                let sql = if sqlx::Connection::is_in_transaction(&*conn) {
                    "ROLLBACK; RESET ALL; DISCARD TEMP; UNLISTEN *; SELECT pg_advisory_unlock_all()"
                } else {
                    "RESET ALL; DISCARD TEMP; UNLISTEN *; SELECT pg_advisory_unlock_all()"
                };
                let ok = sqlx::raw_sql(sql).execute(&mut *conn).await.is_ok();
                Ok(ok)
            })
        })
}

impl Db {
    /// Mở pool (lười: kết nối tạo khi cần). Không kiểm role ứng dụng (xem [`Self::connect`]).
    pub fn connect_lazy(cfg: &DbConfig) -> Result<Self, DbError> {
        if cfg.acquire_timeout.is_zero() {
            return Err(DbError::Config("acquire_timeout phải lớn hơn 0".to_owned()));
        }
        let pool = pool_options(cfg.pool_size, cfg.acquire_timeout).connect_lazy_with(cfg.connect_options()?);
        let owner = pool_options(2, cfg.acquire_timeout).connect_lazy_with(cfg.owner_connect_options()?);
        Ok(Self {
            pool,
            owner,
            inner: Arc::new(Inner {
                required_migration: cfg.required_migration.clone(),
                app_role: cfg.app_role.clone(),
                grantee: cfg.app_grantee()?,
                passed: RwLock::new(HashMap::new()),
                migrated: RwLock::new(None),
            }),
        })
    }

    /// Mở pool, kiểm ngay một kết nối và kiểm phiên ứng dụng KHÔNG bỏ qua RLS (fail-closed): role ứng dụng phải có và
    /// không superuser/BYPASSRLS; không đặt role ứng dụng thì chính người dùng trong URL cũng vậy.
    pub async fn connect(cfg: &DbConfig) -> Result<Self, DbError> {
        let db = Self::connect_lazy(cfg)?;
        if let Some(role) = &cfg.app_role {
            let mut owner = db.owner.acquire().await?;
            let ok: Option<bool> =
                sqlx::query_scalar("SELECT pg_has_role(session_user, oid, 'MEMBER') FROM pg_roles WHERE rolname = $1")
                    .bind(role)
                    .fetch_optional(&mut *owner)
                    .await?;
            if ok != Some(true) {
                return Err(DbError::AppRoleMissing(role.clone()));
            }
        }
        let mut conn = db.pool.acquire().await?;
        let (who, bypass): (String, bool) = sqlx::query_as(
            "SELECT current_user::text, rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user",
        )
        .fetch_one(&mut *conn)
        .await?;
        if bypass {
            return Err(DbError::RlsBypassed(who));
        }
        Ok(db)
    }

    /// Bảng toàn cục (`orgs`, `org_members`, `org_routes`, `users`…), không gắn tổ chức.
    pub fn platform(&self) -> PlatformDb {
        PlatformDb {
            pool: self.pool.clone(),
        }
    }

    /// Pool ứng dụng thô (role ứng dụng, không gắn tổ chức): `NOTIFY`/`LISTEN`, truy vấn không đụng bảng nghiệp vụ.
    pub fn raw_pool(&self) -> &PgPool {
        &self.pool
    }

    /// Pool chủ (người dùng trong URL, không đổi role): **chỉ** migrator và DDL lúc khởi động.
    pub fn owner_pool(&self) -> &PgPool {
        &self.owner
    }

    /// Role ứng dụng đang dùng (`None` = chính người dùng trong URL).
    pub fn app_role(&self) -> Option<&str> {
        self.inner.app_role.as_deref()
    }

    /// Role mà phiên ứng dụng chạy và cần quyền trên bảng: [`Self::app_role`], không có thì người dùng LOGIN của
    /// `DATABASE_URL_APP`.
    pub fn app_grantee(&self) -> Option<&str> {
        self.inner.grantee.as_deref()
    }

    pub async fn close(&self) {
        self.pool.close().await;
        self.owner.close().await;
    }

    /// Handle cho một tổ chức, sau khi qua cổng: tổ chức phải có trong `orgs` với `status = 'active'`, DB phải migrate tới
    /// `required_migration`.
    pub async fn tenant(&self, company: OrgRef) -> Result<TenantDb, DbError> {
        let cached = self
            .inner
            .passed
            .read()
            .ok()
            .and_then(|m| m.get(&company.id).copied())
            .is_some_and(|t| t.elapsed() < GATE_CACHE_TTL);
        if !cached {
            self.check_company(company).await?;
            if let Ok(mut m) = self.inner.passed.write() {
                m.insert(company.id, Instant::now());
            }
        }
        Ok(TenantDb {
            pool: self.pool.clone(),
            company,
        })
    }

    async fn check_company(&self, company: OrgRef) -> Result<(), DbError> {
        let mut conn = self.platform().acquire().await?;
        let migrated = self
            .inner
            .migrated
            .read()
            .ok()
            .and_then(|m| *m)
            .is_some_and(|t| t.elapsed() < GATE_CACHE_TTL);
        if !migrated {
            let have = latest_applied(&mut conn).await?;
            let need = &self.inner.required_migration;
            match have {
                Some(h) if h.as_str() >= need.as_str() => {
                    if let Ok(mut m) = self.inner.migrated.write() {
                        *m = Some(Instant::now());
                    }
                }
                h => {
                    return Err(DbError::CompanyNotMigrated {
                        company: company.id,
                        have: h.unwrap_or_else(|| "(chưa có)".to_owned()),
                        need: need.clone(),
                    });
                }
            }
        }
        let status: Option<String> = sqlx::query_scalar("SELECT status FROM orgs WHERE id = $1")
            .bind(i64::from(company.id))
            .fetch_optional(&mut *conn)
            .await?;
        match status {
            None => Err(DbError::UnknownCompany(company.id)),
            Some(s) if s != "active" => Err(DbError::CompanyInactive {
                company: company.id,
                status: s,
            }),
            Some(_) => Ok(()),
        }
    }
}

/// Tên migration lớn nhất đã chạy xong (không lỗi, không rolled back) trong `public._prisma_migrations`; `None` nếu
/// chưa có bảng hoặc chưa có dòng.
pub(crate) async fn latest_applied(conn: &mut PgConnection) -> Result<Option<String>, DbError> {
    let exists: bool = sqlx::query_scalar("SELECT to_regclass('public._prisma_migrations') IS NOT NULL")
        .fetch_one(&mut *conn)
        .await?;
    if !exists {
        return Ok(None);
    }
    Ok(sqlx::query_scalar(
        "SELECT max(migration_name COLLATE \"C\")::text FROM public._prisma_migrations \
         WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
    )
    .fetch_one(&mut *conn)
    .await?)
}

/// Handle của một tổ chức: không giữ kết nối. Clone rẻ.
#[derive(Debug, Clone)]
pub struct TenantDb {
    pool: PgPool,
    company: OrgRef,
}

impl TenantDb {
    pub fn company(&self) -> OrgRef {
        self.company
    }

    /// Lấy kết nối và đặt `app.org_id` của phiên.
    pub async fn acquire(&self) -> Result<TenantConn, DbError> {
        let mut conn = self.pool.acquire().await?;
        set_org(&mut conn, self.company).await?;
        shadow_read_only(&mut conn).await?;
        Ok(TenantConn {
            conn,
            company: self.company,
        })
    }

    /// Mở giao dịch: đặt `app.org_id` trước rồi mới `BEGIN`.
    pub async fn begin(&self) -> Result<TenantTx, DbError> {
        let mut conn = self.pool.acquire().await?;
        set_org(&mut conn, self.company).await?;
        shadow_read_only(&mut conn).await?;
        let tx = Transaction::begin(conn, None).await?;
        Ok(TenantTx {
            tx,
            company: self.company,
        })
    }
}

/// Đang chạy shadow (K28) ⇒ phiên chỉ đọc. Đặt ở mức PHIÊN vì `TenantDb` lấy kết nối theo nhu cầu chứ không bọc cả handler trong
/// một giao dịch; `RESET ALL` của `after_release` trả kết nối về nguyên trạng khi nó quay lại pool.
async fn shadow_read_only(conn: &mut PgConnection) -> Result<(), DbError> {
    if trinity_kernel::shadow::active() {
        sqlx::query("SET default_transaction_read_only = on")
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

async fn set_org(conn: &mut PgConnection, org: OrgRef) -> Result<(), DbError> {
    sqlx::query("SELECT set_config('app.org_id', $1, false)")
        .bind(org.id.to_string())
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Kết nối đã gắn một tổ chức. Dùng như `&mut PgConnection` (`&mut *conn`). Trả về pool khi drop.
#[derive(Debug)]
pub struct TenantConn {
    conn: PoolConnection<Postgres>,
    company: OrgRef,
}

impl TenantConn {
    pub fn company(&self) -> OrgRef {
        self.company
    }
}

impl Deref for TenantConn {
    type Target = PgConnection;
    fn deref(&self) -> &PgConnection {
        &self.conn
    }
}

impl DerefMut for TenantConn {
    fn deref_mut(&mut self) -> &mut PgConnection {
        &mut self.conn
    }
}

/// Giao dịch của một tổ chức. Drop mà không `commit` ⇒ rollback (sqlx xếp `ROLLBACK`, `after_release` dọn thêm).
#[derive(Debug)]
pub struct TenantTx {
    tx: Transaction<'static, Postgres>,
    company: OrgRef,
}

impl TenantTx {
    pub fn company(&self) -> OrgRef {
        self.company
    }

    pub async fn commit(self) -> Result<(), DbError> {
        Ok(self.tx.commit().await?)
    }

    pub async fn rollback(self) -> Result<(), DbError> {
        Ok(self.tx.rollback().await?)
    }
}

impl Deref for TenantTx {
    type Target = PgConnection;
    fn deref(&self) -> &PgConnection {
        &self.tx
    }
}

impl DerefMut for TenantTx {
    fn deref_mut(&mut self) -> &mut PgConnection {
        &mut self.tx
    }
}

/// Truy cập bảng toàn cục: phiên đặt `app.platform = on` (policy của bảng toàn cục cho thấy mọi tổ chức); bảng nghiệp vụ
/// vẫn lỗi vì không có `app.org_id`.
#[derive(Debug, Clone)]
pub struct PlatformDb {
    pool: PgPool,
}

async fn set_platform(conn: &mut PgConnection) -> Result<(), DbError> {
    sqlx::query("SELECT set_config('app.platform', 'on', false)")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

impl PlatformDb {
    pub async fn acquire(&self) -> Result<PlatformConn, DbError> {
        let mut conn = self.pool.acquire().await?;
        set_platform(&mut conn).await?;
        shadow_read_only(&mut conn).await?;
        Ok(PlatformConn { conn })
    }

    pub async fn begin(&self) -> Result<PlatformTx, DbError> {
        let mut conn = self.pool.acquire().await?;
        set_platform(&mut conn).await?;
        shadow_read_only(&mut conn).await?;
        Ok(PlatformTx {
            tx: Transaction::begin(conn, None).await?,
        })
    }
}

/// Kết nối không gắn tổ chức.
#[derive(Debug)]
pub struct PlatformConn {
    conn: PoolConnection<Postgres>,
}

impl Deref for PlatformConn {
    type Target = PgConnection;
    fn deref(&self) -> &PgConnection {
        &self.conn
    }
}

impl DerefMut for PlatformConn {
    fn deref_mut(&mut self) -> &mut PgConnection {
        &mut self.conn
    }
}

/// Giao dịch không gắn tổ chức.
#[derive(Debug)]
pub struct PlatformTx {
    tx: Transaction<'static, Postgres>,
}

impl PlatformTx {
    pub async fn commit(self) -> Result<(), DbError> {
        Ok(self.tx.commit().await?)
    }

    pub async fn rollback(self) -> Result<(), DbError> {
        Ok(self.tx.rollback().await?)
    }
}

impl Deref for PlatformTx {
    type Target = PgConnection;
    fn deref(&self) -> &PgConnection {
        &self.tx
    }
}

impl DerefMut for PlatformTx {
    fn deref_mut(&mut self) -> &mut PgConnection {
        &mut self.tx
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn org_ref() {
        assert_eq!(OrgRef::new(1).unwrap(), OrgRef::DEFAULT);
        assert_eq!(OrgRef::new(42).unwrap().id(), 42);
        assert!(OrgRef::new(0).is_err());
        assert!(OrgRef::new(-1).is_err());
        assert!(OrgRef::new(i64::from(i32::MAX) + 1).is_err());
    }

    #[test]
    fn tu_choi_pooler_va_bo_tham_so_prisma() {
        let ok = |u: &str| DbConfig::new(u).connect_options();
        assert!(matches!(
            ok("postgresql://u:p@h/db?pgbouncer=true"),
            Err(DbError::PoolerUrl)
        ));
        assert!(matches!(
            ok("postgresql://u:p@ep-x-pooler.neon.tech/db"),
            Err(DbError::PoolerUrl)
        ));
        assert!(ok("postgresql://u:p@h:5432/db?schema=public&connection_limit=5&sslmode=disable").is_ok());
        assert!(ok("postgresql://u:p@h/db?pgbouncer=false").is_ok());
    }

    fn env(pairs: &[(&str, &str)]) -> Result<DbConfig, DbError> {
        let m: HashMap<String, String> = pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
        DbConfig::from_lookup(|k| m.get(k).cloned())
    }

    #[test]
    fn doc_env() {
        const POOLED: &str = "postgresql://u:p@ep-x-pooler.neon.tech/db";
        const DIRECT: &str = "postgresql://u:p@ep-x.neon.tech/db";
        let c = env(&[("DATABASE_URL", POOLED), ("DIRECT_DATABASE_URL", DIRECT)]).unwrap();
        assert_eq!(c.url.as_str(), DIRECT);
        assert_eq!(c.app_role.as_deref(), Some(DEFAULT_APP_ROLE));
        let e = env(&[("DATABASE_URL", POOLED)]).unwrap_err();
        assert!(matches!(e, DbError::PoolerUrl));
        assert!(e.to_string().contains("DIRECT_DATABASE_URL"));
        assert!(matches!(env(&[]), Err(DbError::MissingUrl)));
        let c = env(&[
            ("DATABASE_URL", DIRECT),
            ("DB_POOL_SIZE", "4"),
            ("PRISMA_CONNECTION_LIMIT", "x"),
        ])
        .unwrap();
        assert_eq!(c.pool_size, 4);
        let c = env(&[("DATABASE_URL", DIRECT), ("PRISMA_CONNECTION_LIMIT", "3")]).unwrap();
        assert_eq!(c.pool_size, 3);
        assert!(env(&[("DATABASE_URL", DIRECT), ("DB_POOL_SIZE", "x")]).is_err());
        assert!(env(&[("DATABASE_URL", DIRECT), ("DB_ACQUIRE_TIMEOUT_MS", "0")]).is_err());
        let c = env(&[("DATABASE_URL", DIRECT), ("DB_STATEMENT_TIMEOUT_MS", "0")]).unwrap();
        assert!(c.statement_timeout.is_zero());
        // Role ứng dụng: rỗng = người dùng trong URL; tên lạ bị từ chối.
        let c = env(&[("DATABASE_URL", DIRECT), ("DB_APP_ROLE", " ")]).unwrap();
        assert_eq!(c.app_role, None);
        let c = env(&[("DATABASE_URL", DIRECT), ("DB_APP_ROLE", "app_x")]).unwrap();
        assert_eq!(c.app_role.as_deref(), Some("app_x"));
        assert!(env(&[("DATABASE_URL", DIRECT), ("DB_APP_ROLE", "x; drop")]).is_err());
        assert!(env(&[("DATABASE_URL", DIRECT), ("DB_APP_ROLE", "App")]).is_err());
        // Role LOGIN riêng cho pool ứng dụng: không SET ROLE thêm, quyền cấp cho người dùng của URL đó.
        let c = env(&[
            ("DATABASE_URL", DIRECT),
            ("DATABASE_URL_APP", "postgresql://trinity_web:p@h/db"),
        ])
        .unwrap();
        assert_eq!((c.app_role.as_deref(), c.app_url.is_some()), (None, true));
        assert_eq!(c.app_grantee().unwrap().as_deref(), Some("trinity_web"));
        assert!(env(&[("DATABASE_URL", DIRECT), ("DATABASE_URL_APP", POOLED)]).is_err());
    }

    #[test]
    fn latest_migration_co_gia_tri() {
        assert!(LATEST_MIGRATION.len() > 4 && LATEST_MIGRATION.as_bytes()[..4].iter().all(u8::is_ascii_digit));
    }
}
