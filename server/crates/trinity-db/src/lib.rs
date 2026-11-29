//! Pool Postgres, `TenantDb`/`PlatformDb`, migrator tương thích Prisma, platform, provision, model sinh tự động.
//!
//! Mọi tổ chức dùng chung bảng; cô lập bằng `org_id` + Row Level Security, phiên đặt `app.org_id`: xem [`Db`],
//! [`TenantDb`] và tài liệu đầu `tenant.rs`.
//!
//! Cổng sự kiện tích hợp + thông báo ([`outbox`]) và kênh đồng bộ `trinity_sync` ([`sync`]) (K36).
//!
//! Struct model sinh tự động ([`models`], `cargo xtask gen-models`) và kiểu cột ghi JSON giống bản Node ([`types`]) (K10).
//!
//! K01 chỉ đặt nền cho cách kiểm truy vấn (docs/rust/PLAN.md mục 4.4, `server/README.md`):
//! - truy vấn tĩnh dùng `sqlx::query!`/`query_scalar!`/`query_as!`, kiểm lúc biên dịch bằng dữ liệu trong
//!   `server/.sqlx/` (`SQLX_OFFLINE=true`), nên `cargo check` và CI không cần DB;
//! - truy vấn có bộ lọc động dùng `QueryBuilder`/`query_as` không macro, giá trị luôn bind, và bắt buộc có test pg.

pub mod migrate;
pub mod outbox;
pub mod pg_error;
pub mod plans;
pub mod platform;
#[rustfmt::skip]
pub mod models;
pub mod prisma_migrate;
pub mod provision;
pub mod sync;
mod tenant;
pub mod testing;
pub mod types;

pub use tenant::{
    CompanyRef, DEFAULT_APP_ROLE, Db, DbConfig, DbError, LATEST_MIGRATION, OrgRef, PlatformConn, PlatformDb,
    PlatformTx, TenantConn, TenantDb, TenantTx, is_pooler_url, valid_role,
};

use sqlx::PgExecutor;

/// Truy vấn tĩnh mẫu: kiểm kết nối DB còn sống. Cũng là truy vấn giữ cho `cargo sqlx prepare --check` có dữ liệu
/// để so ngay từ K01.
/// `SELECT <cột> FROM <bảng> <phần sau>` với danh sách cột lấy từ model (luật `sql-star`: không dùng `SELECT *`, vì khi thêm
/// cột thì statement cache gặp `cached plan must not change result type`). `tail` bắt đầu bằng
/// khoảng trắng hoặc rỗng, ví dụ `" WHERE id = $1"`.
#[must_use]
pub fn select_from<M: models::Model>(tail: &'static str) -> sqlx::AssertSqlSafe<String> {
    let info = M::INFO;
    let cols = info
        .columns
        .iter()
        .map(|c| format!("\"{}\"", c.name))
        .collect::<Vec<_>>()
        .join(", ");
    // Tên cột/bảng là hằng của model sinh tự động và `tail` là literal: không có dữ liệu ngoài.
    sqlx::AssertSqlSafe(format!("SELECT {cols} FROM \"{}\"{tail}", info.table))
}

pub async fn ping<'e>(db: impl PgExecutor<'e>) -> Result<i32, sqlx::Error> {
    sqlx::query_scalar!(r#"SELECT 1::int4 AS "one!""#).fetch_one(db).await
}
