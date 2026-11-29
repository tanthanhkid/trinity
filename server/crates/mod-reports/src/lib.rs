//! Báo cáo tổng quan (M20, docs/rust/PLAN.md mục 1.2): 7 route `/api/v1/reports/…` chuyển từ `services/crm/src/reports`.
//!
//! | Route | Hàm |
//! |---|---|
//! | `GET /reports/overview` | [`overview::get`] |
//! | `GET /reports/dashboard-overview` | [`dashboard::get_overview`] (cache 300 giây) |
//! | `GET /reports/dashboard-tasks` | [`tasks::get`] |
//! | `GET /reports/dashboard-filter-roster` | [`roster::get`] |
//! | `GET /reports/dashboard-channels` | [`channels::get`] |
//! | `GET /reports/dashboard-stats-today` | [`stats_today::get`] (cache 15 giây) |
//! | `GET /reports/dashboard-trend-14d` | [`trend::get`] (cache 120 giây) |
//! | `GET /reports/marketing-summary` | [`marketing::get`] (trung tâm Marketing) |
//! | `GET /reports/dashboard-command-center` | [`command_center::get`] (cache 120 giây; chỉ có ở Rust, #606) |
//!
//! Mỗi hàm nhận [`Ctx`] và [`Actor`] (do guard của router điền), trả `Value` đúng hình dạng bản TS. Router nối ở [`routes`].

#![allow(clippy::result_large_err)]

pub mod buckets;
pub mod cache;
pub mod channels;
pub mod command_center;
pub mod custom;
pub mod custom_def;
pub mod custom_presets;
pub mod custom_sources;
pub mod customers;
pub mod dashboard;
pub mod filter;
pub mod marketing;
pub mod overview;
pub mod performance;
pub mod period;
pub mod roster;
pub mod routes;
pub mod stats_today;
pub mod tasks;
pub mod trend;

use chrono::{DateTime, Utc};
use trinity_db::pg_error::app_error;
use trinity_db::{CompanyRef, Db};
use trinity_kernel::error::AppError;

pub use routes::{api_router, specs};

pub type R<T> = Result<T, AppError>;

/// Phụ thuộc của module.
pub struct Ctx {
    pub db: Db,
    pub cache: cache::ReadCache,
}

impl Ctx {
    pub async fn conn(&self, company: CompanyRef) -> R<trinity_db::TenantConn> {
        let t = self.db.tenant(company).await.map_err(AppError::internal)?;
        t.acquire().await.map_err(AppError::internal)
    }

    pub async fn begin(&self, company: CompanyRef) -> R<trinity_db::TenantTx> {
        let t = self.db.tenant(company).await.map_err(AppError::internal)?;
        t.begin().await.map_err(AppError::internal)
    }
}

/// Người gọi, do guard của router điền.
#[derive(Debug, Clone)]
pub struct Actor {
    pub user_id: i32,
    pub company: CompanyRef,
    pub is_admin: bool,
    /// `true` ⇒ che SĐT trong báo cáo (đường AI/MCP); route HTTP đặt `false`.
    pub mask_phones: bool,
}

pub(crate) fn db(e: sqlx::Error) -> AppError {
    app_error(&e)
}

/// Tập người dùng mà số liệu được tính theo. Mọi thành viên xem số liệu toàn tổ chức (`All`); `Ids` chỉ sinh ra từ bộ lọc
/// "Nhân viên" tuỳ chọn của màn Tổng quan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Who {
    All,
    Ids(Vec<i32>),
}

impl Who {
    /// Tách thành (`all`, `ids`) để bind vào SQL `($n OR col = ANY($m))`.
    pub(crate) fn split(&self) -> (bool, Vec<i32>) {
        match self {
            Who::All => (true, Vec::new()),
            Who::Ids(v) => (false, v.clone()),
        }
    }
}

/// Chuỗi khoá cache theo tập người dùng: `all` / id đã sắp nối `-`.
pub(crate) fn owner_part(o: Option<&Who>) -> String {
    match o {
        None => "none".to_owned(),
        Some(Who::All) => "all".to_owned(),
        Some(Who::Ids(v)) => {
            let mut v = v.clone();
            v.sort_unstable();
            v.iter().map(i32::to_string).collect::<Vec<_>>().join("-")
        }
    }
}

pub(crate) fn now() -> DateTime<Utc> {
    Utc::now()
}

/// `Date.toISOString()`: mili giây, hậu tố `Z`.
pub(crate) fn iso(d: DateTime<Utc>) -> String {
    d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}
