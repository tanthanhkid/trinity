//! `trinity migrate` (K07, PLAN 4.5).

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use clap::Args;
use trinity_db::migrate::{self, LOCK_ATTEMPTS};
use trinity_db::prisma_migrate::{self as pm, Migration};
use trinity_db::{Db, DbConfig};

#[derive(Debug, Args)]
pub struct MigrateArgs {
    /// Chỉ in trạng thái, không chạy gì.
    #[arg(long)]
    status: bool,
    /// Đọc migration từ thư mục này thay cho bộ nhúng trong binary.
    #[arg(long)]
    dir: Option<PathBuf>,
}

pub fn run(args: MigrateArgs) -> ExitCode {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => return fail(&format!("không tạo được runtime: {e}")),
    };
    match rt.block_on(run_async(args)) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(e) => fail(&e),
    }
}

fn fail(msg: &str) -> ExitCode {
    let _ = writeln!(std::io::stderr(), "trinity migrate: {msg}");
    ExitCode::FAILURE
}

fn out(line: &str) {
    let _ = writeln!(std::io::stdout(), "{line}");
}

/// Chạy migration trên `public` bằng người dùng của `DATABASE_URL` (chủ bảng), chép schema `c_N` cũ (nếu còn) vào bảng
/// chung, rồi tạo/cấp quyền role ứng dụng (`DB_APP_ROLE`, mặc định `trinity_app`) mà `serve` dùng.
async fn run_async(args: MigrateArgs) -> Result<bool, String> {
    let migrations: Vec<Migration> = match &args.dir {
        Some(d) => pm::read_migrations_dir(d).map_err(|e| e.to_string())?,
        None => migrate::embedded_migrations(),
    };
    if migrations.is_empty() {
        return Err("không có migration nào".to_owned());
    }
    let mut cfg = DbConfig::from_env().map_err(|e| e.to_string())?;
    // Migration có thể chạy lâu: không giới hạn thời gian câu lệnh.
    cfg.statement_timeout = Duration::ZERO;
    cfg.pool_size = 1;
    // Role nhận quyền: DB_APP_ROLE, hoặc người dùng LOGIN của DATABASE_URL_APP.
    let grantee = cfg.app_grantee().map_err(|e| e.to_string())?;
    let db = Db::connect_lazy(&cfg).map_err(|e| e.to_string())?;
    let mut conn = db.owner_pool().acquire().await.map_err(|e| e.to_string())?;
    let ok = if args.status {
        print_status(&mut conn, "public", &migrations).await?
    } else {
        match migrate::deploy_with_retry(&mut conn, "public", &migrations, LOCK_ATTEMPTS, Duration::from_secs(1)).await
        {
            Ok(done) => {
                report_done("public", &done);
                after_migrate(&mut conn, grantee.as_deref()).await
            }
            Err(e) => {
                out(&format!("public: LỖI {e}"));
                false
            }
        }
    };
    drop(conn);
    db.close().await;
    Ok(ok)
}

/// Sau migration: chép schema `c_N` cũ, rồi role ứng dụng. Lỗi in ra và trả `false`.
async fn after_migrate(conn: &mut sqlx::PgConnection, app_role: Option<&str>) -> bool {
    let mut ok = true;
    match migrate::import_legacy_schemas(conn).await {
        Ok(done) => {
            for d in done {
                let total: u64 = d.rows.values().sum();
                out(&format!(
                    "{}: đã chép {total} dòng ({} bảng) vào bảng chung với org_id = {}, schema cũ đổi tên thành legacy_{}",
                    d.schema,
                    d.rows.len(),
                    d.org_id,
                    d.schema
                ));
            }
        }
        Err(e) => {
            out(&format!("chép schema công ty cũ: LỖI {e}"));
            ok = false;
        }
    }
    if let Some(role) = app_role {
        match migrate::ensure_app_role(conn, role).await {
            Ok(()) => out(&format!("role ứng dụng \"{role}\": đã cấp quyền")),
            Err(e) => {
                out(&format!("role ứng dụng \"{role}\": LỖI {e}"));
                ok = false;
            }
        }
    }
    ok
}

fn report_done(schema: &str, done: &[String]) {
    if done.is_empty() {
        out(&format!("{schema}: không còn migration nào phải chạy"));
    } else {
        out(&format!(
            "{schema}: đã chạy {} migration: {}",
            done.len(),
            done.join(", ")
        ));
    }
}

async fn print_status(conn: &mut sqlx::PgConnection, schema: &str, migrations: &[Migration]) -> Result<bool, String> {
    let st = pm::status(conn, schema, migrations).await.map_err(|e| e.to_string())?;
    if st.up_to_date() && st.checksum_mismatch.is_empty() {
        out(&format!("{schema}: đã cập nhật ({} migration)", migrations.len()));
        return Ok(true);
    }
    if !st.initialized {
        out(&format!("{schema}: chưa có _prisma_migrations"));
    }
    if !st.pending.is_empty() {
        out(&format!("{schema}: chưa chạy: {}", st.pending.join(", ")));
    }
    if !st.failed.is_empty() {
        out(&format!("{schema}: lỗi dở dang: {}", st.failed.join(", ")));
    }
    if !st.checksum_mismatch.is_empty() {
        out(&format!(
            "{schema}: nội dung đã sửa sau khi chạy: {}",
            st.checksum_mismatch.join(", ")
        ));
    }
    // Nội dung migration đã sửa sau khi chạy cũng là lỗi (Prisma `migrate dev` cũng chặn).
    Ok(st.up_to_date() && st.checksum_mismatch.is_empty())
}
