//! Dàn dựng cho test pg (chỉ dùng trong test): DB trống riêng đã chạy đủ migration + role ứng dụng, và kết nối "như ứng
//! dụng" gắn một tổ chức (role ứng dụng + `app.org_id`) để SQL thô của test cũng chịu RLS.
//!
//! `TEST_DATABASE_URL` là DB gốc; người dùng trong URL cần quyền tạo DB và tạo role (CI: superuser).

use sqlx::{AssertSqlSafe, Connection, PgConnection};

use crate::migrate::{self, LOCK_ATTEMPTS};
use crate::tenant::DEFAULT_APP_ROLE;
use crate::{Db, DbConfig, OrgRef};

/// `TEST_DATABASE_URL` (bắt buộc với test pg).
pub fn base_url() -> String {
    std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL")
}

/// URL cùng máy chủ với `TEST_DATABASE_URL`, DB khác.
pub fn url_for(db: &str) -> String {
    let base = base_url();
    let (head, query) = base
        .split_once('?')
        .map_or((base.as_str(), None), |(h, q)| (h, Some(q)));
    let (server, _) = head.rsplit_once('/').expect("URL có tên DB");
    query.map_or_else(|| format!("{server}/{db}"), |q| format!("{server}/{db}?{q}"))
}

/// Chạy SQL thô (nhiều câu), lỗi thì panic kèm câu lệnh.
pub async fn exec(c: &mut PgConnection, sql: &str) {
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(&mut *c)
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

/// Một DB trống đã migrate; xoá khi drop.
pub struct TestDatabase {
    pub name: String,
    pub url: String,
}

impl TestDatabase {
    /// Tạo DB `<DB gốc>_<tag>_<pid>_<n>`, chạy mọi migration nhúng trên `public` và cấp quyền role ứng dụng.
    pub async fn new(tag: &str) -> Self {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let base = base_url();
        let dbname = base
            .split_once('?')
            .map_or(base.as_str(), |(h, _)| h)
            .rsplit_once('/')
            .map(|(_, d)| d.to_owned())
            .expect("URL có tên DB");
        let name = format!(
            "{dbname}_{tag}_{}_{}",
            std::process::id(),
            N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        let mut admin = PgConnection::connect(&base).await.expect("nối DB gốc");
        exec(&mut admin, &format!("DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)")).await;
        exec(&mut admin, &format!("CREATE DATABASE \"{name}\"")).await;
        let url = url_for(&name);
        let mut c = PgConnection::connect(&url).await.expect("nối DB test");
        migrate::deploy_with_retry(
            &mut c,
            "public",
            &migrate::embedded_migrations(),
            LOCK_ATTEMPTS,
            std::time::Duration::from_millis(200),
        )
        .await
        .expect("migrate");
        migrate::ensure_app_role(&mut c, DEFAULT_APP_ROLE)
            .await
            .expect("role ứng dụng");
        Self { name, url }
    }

    /// Pool ứng dụng (role ứng dụng) trên DB này.
    pub fn db(&self, pool_size: u32) -> Db {
        let mut cfg = DbConfig::new(self.url.clone());
        cfg.pool_size = pool_size;
        cfg.acquire_timeout = std::time::Duration::from_secs(30);
        cfg.statement_timeout = std::time::Duration::ZERO;
        Db::connect_lazy(&cfg).expect("pool")
    }

    /// Kết nối chủ (bỏ qua RLS nếu là superuser): chỉ để dựng/kiểm dữ liệu chéo tổ chức.
    pub async fn owner(&self) -> PgConnection {
        PgConnection::connect(&self.url).await.expect("nối DB test")
    }

    /// Kết nối như ứng dụng gắn tổ chức `org`.
    pub async fn org_conn(&self, org: OrgRef) -> PgConnection {
        org_conn(&self.url, org).await
    }
}

impl Drop for TestDatabase {
    fn drop(&mut self) {
        let name = self.name.clone();
        let _ = std::thread::spawn(move || {
            let Ok(rt) = tokio::runtime::Builder::new_current_thread().enable_all().build() else {
                return;
            };
            rt.block_on(async {
                if let Ok(mut admin) = PgConnection::connect(&base_url()).await {
                    let _ = sqlx::raw_sql(AssertSqlSafe(format!(
                        "DROP DATABASE IF EXISTS \"{name}\" WITH (FORCE)"
                    )))
                    .execute(&mut admin)
                    .await;
                }
            });
        })
        .join();
    }
}

/// Kết nối như ứng dụng (role [`DEFAULT_APP_ROLE`]) gắn tổ chức `org`: SQL thô chỉ thấy/ghi dòng của tổ chức đó.
pub async fn org_conn(url: &str, org: OrgRef) -> PgConnection {
    let mut c = PgConnection::connect(url).await.expect("nối DB");
    exec(
        &mut c,
        &format!(
            "SET ROLE {DEFAULT_APP_ROLE}; SELECT set_config('app.org_id', '{}', false);",
            org.id()
        ),
    )
    .await;
    c
}

/// Kết nối thô (người dùng của URL, thường là superuser: bỏ qua RLS) đã đặt `app.org_id = 1` để câu `INSERT` thô của test
/// nhận `org_id` mặc định của tổ chức 1. Chỉ dựng/dọn dữ liệu thử; đọc chéo tổ chức thì lọc `org_id` rõ ràng.
///
/// Kèm theo: đẩy sequence của vài bảng hay bị test chèn id cố định (sau `TRUNCATE … RESTART IDENTITY` của test khác) lên
/// tới id lớn nhất, để `INSERT` dùng id mặc định của test chạy sau không đụng `…_pkey` khi cả bộ test pg chạy trên một DB.
pub async fn connect_org1(url: &str) -> Result<PgConnection, sqlx::Error> {
    let mut c = PgConnection::connect(url).await?;
    sqlx::query("SELECT set_config('app.org_id', '1', false)")
        .execute(&mut c)
        .await?;
    sqlx::raw_sql(
        "SELECT setval(pg_get_serial_sequence(t, 'id'), m) FROM (VALUES
            ('users', (SELECT max(id) FROM users)), ('teams', (SELECT max(id) FROM teams)),
            ('kanban_boards', (SELECT max(id) FROM kanban_boards)), ('kanban_columns', (SELECT max(id) FROM kanban_columns)),
            ('contacts', (SELECT max(id) FROM contacts)), ('setting_options', (SELECT max(id) FROM setting_options))
          ) AS s(t, m) WHERE m IS NOT NULL AND m >= (SELECT coalesce(last_value, 0) FROM pg_sequences
            WHERE schemaname = 'public' AND sequencename = split_part(pg_get_serial_sequence(t, 'id'), '.', 2))",
    )
    .execute(&mut c)
    .await?;
    Ok(c)
}
