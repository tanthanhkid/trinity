//! `trinity migrate` chạy thật (K07). Cần Postgres có `public` đã migrate bằng Prisma (như job Rust pg tests) và
//! Prisma CLI: `TEST_DATABASE_URL=… cargo test -p trinity-bin --test migrate_cli -- --ignored`.

use std::process::{Command, Output};

fn url() -> String {
    std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL")
}

fn trinity(args: &[&str], env: &[(&str, &str)]) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_trinity"));
    c.arg("migrate").args(args).env_clear().env("DATABASE_URL", url());
    if let Ok(p) = std::env::var("PATH") {
        c.env("PATH", p);
    }
    for (k, v) in env {
        c.env(k, v);
    }
    c.output().expect("chạy được binary trinity")
}

fn text(o: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&o.stdout),
        String::from_utf8_lossy(&o.stderr)
    )
}

#[test]
#[ignore = "cần Postgres và Prisma CLI: xem đầu tệp"]
fn migrate_public_do_prisma_migrate_la_thao_tac_rong() {
    let o = trinity(&["--status"], &[]);
    assert!(
        o.status.success() && text(&o).contains("public: đã cập nhật"),
        "{}",
        text(&o)
    );
    let o = trinity(&[], &[]);
    assert!(
        o.status.success()
            && text(&o).contains("public: không còn migration nào phải chạy")
            && text(&o).contains("role ứng dụng \"trinity_app\": đã cấp quyền"),
        "{}",
        text(&o)
    );
}

#[test]
#[ignore = "cần Postgres: xem đầu tệp"]
fn co_bo_cu_bi_tu_choi() {
    // `--companies`/`--schema` (mỗi công ty một schema) đã bỏ.
    let o = trinity(&["--companies"], &[]);
    assert!(!o.status.success(), "{}", text(&o));
}
