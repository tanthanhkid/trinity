//! `trinity migrate` (PLAN 4.5): chạy migration nhúng trên schema `public` bằng migrator tương thích Prisma
//! ([`crate::prisma_migrate`]), rồi:
//! - chép dữ liệu schema công ty cũ `c_N` (bản đa công ty theo schema) vào bảng chung với `org_id = N`
//!   ([`import_legacy_schemas`]);
//! - tạo role ứng dụng (không phải chủ bảng, không BYPASSRLS) và cấp quyền trên mọi bảng ([`ensure_app_role`]).

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use sqlx::{AssertSqlSafe, PgConnection};

use crate::LATEST_MIGRATION;
use crate::prisma_migrate::{self as pm, MigrateError, Migration};
use crate::tenant::valid_role;

include!(concat!(env!("OUT_DIR"), "/embedded_migrations.rs"));

/// Số lần thử lấy khoá migrate, tính cả lần đầu (mỗi lần chờ tối đa [`pm::LOCK_TIMEOUT_MS`]).
pub const LOCK_ATTEMPTS: u32 = 3;

/// Migration cuối cùng của thời mỗi công ty một schema: schema `c_N` phải tới bản này mới chép được.
pub const LAST_SCHEMA_PER_COMPANY_MIGRATION: &str = "0034_bo_luong_nhan_su_cham_cong";

/// Bộ migration nhúng lúc biên dịch (nguyên văn từng byte `server/prisma/migrations/*/migration.sql`).
pub fn embedded_migrations() -> Vec<Migration> {
    EMBEDDED
        .iter()
        .map(|(name, script)| Migration {
            name: (*name).to_owned(),
            script: (*script).to_owned(),
        })
        .collect()
}

/// Lỗi lấy khoá hết giờ (`lock_timeout`): tiến trình khác đang migrate.
fn is_lock_timeout(e: &MigrateError) -> bool {
    matches!(e, MigrateError::Db(sqlx::Error::Database(d)) if d.code().as_deref() == Some("55P03"))
}

/// [`pm::deploy`] có thử lại khi lấy khoá hết giờ, tối đa `attempts` lần, nghỉ `pause` giữa hai lần.
pub async fn deploy_with_retry(
    conn: &mut PgConnection,
    schema: &str,
    migrations: &[Migration],
    attempts: u32,
    pause: Duration,
) -> Result<Vec<String>, MigrateError> {
    let mut left = attempts.max(1);
    loop {
        match pm::deploy(conn, schema, migrations).await {
            Err(e) if is_lock_timeout(&e) && left > 1 => {
                left -= 1;
                tokio::time::sleep(pause).await;
            }
            other => return other,
        }
    }
}

/// Bản nhúng có tên mới nhất bằng [`LATEST_MIGRATION`] (cùng một thư mục lúc biên dịch).
pub fn latest_embedded() -> &'static str {
    EMBEDDED.last().map_or(LATEST_MIGRATION, |(n, _)| n)
}

fn other(msg: String) -> MigrateError {
    MigrateError::Io(std::io::Error::other(msg))
}

// ------------------------------------------------------------------------------------------------- role ứng dụng

/// Tạo role ứng dụng nếu chưa có (`NOLOGIN NOINHERIT`, không superuser, không BYPASSRLS), cho người dùng đang migrate
/// `SET ROLE` sang được, và cấp `SELECT/INSERT/UPDATE/DELETE` trên mọi bảng của `public` và `platform` (không TRUNCATE:
/// TRUNCATE bỏ qua RLS), dùng sequence, gọi hàm; quyền mặc định cho bảng tạo sau. Chạy lại bao nhiêu lần cũng được.
/// Role đã có mà là superuser/BYPASSRLS ⇒ lỗi (RLS sẽ vô hiệu).
pub async fn ensure_app_role(conn: &mut PgConnection, role: &str) -> Result<(), MigrateError> {
    let role = valid_role(role).map_err(|e| other(e.to_string()))?;
    let q = format!("\"{role}\"");
    let row: Option<(bool, bool)> = sqlx::query_as("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1")
        .bind(role)
        .fetch_optional(&mut *conn)
        .await?;
    match row {
        Some((s, b)) if s || b => {
            return Err(other(format!(
                "role \"{role}\" là superuser hoặc BYPASSRLS: Row Level Security sẽ không có tác dụng, chọn DB_APP_ROLE khác"
            )));
        }
        Some(_) => {}
        None => {
            sqlx::raw_sql(AssertSqlSafe(format!("CREATE ROLE {q} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS")))
                .execute(&mut *conn)
                .await
                .map_err(|e| {
                    other(format!(
                        "không tạo được role \"{role}\" ({e}). Người dùng DB cần quyền CREATEROLE, hoặc nhờ quản trị DB chạy: \
                         CREATE ROLE {q} NOLOGIN NOINHERIT; GRANT {q} TO <người dùng của DATABASE_URL>;"
                    ))
                })?;
        }
    }
    let member: bool = sqlx::query_scalar("SELECT pg_has_role(session_user, $1, 'MEMBER')")
        .bind(role)
        .fetch_one(&mut *conn)
        .await?;
    if !member {
        sqlx::raw_sql(AssertSqlSafe(format!("GRANT {q} TO SESSION_USER")))
            .execute(&mut *conn)
            .await?;
    }
    let mut sql = format!(
        "GRANT USAGE ON SCHEMA public TO {q};
         GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {q};
         REVOKE INSERT, UPDATE, DELETE ON public._prisma_migrations FROM {q};
         GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {q};
         GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO {q};
         ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {q};
         ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {q};"
    );
    let has_platform: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'platform')")
            .fetch_one(&mut *conn)
            .await?;
    if has_platform {
        sql.push_str(&format!(
            "GRANT USAGE ON SCHEMA platform TO {q};
             GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA platform TO {q};
             GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA platform TO {q};"
        ));
    }
    sqlx::raw_sql(AssertSqlSafe(sql)).execute(&mut *conn).await?;
    Ok(())
}

// ------------------------------------------------------------------------------------------------- schema c_N cũ

/// `c_N` (N ≥ 2, không số 0 đứng đầu) ⇒ N.
pub fn legacy_org_id(schema: &str) -> Option<i64> {
    let d = schema.strip_prefix("c_")?;
    if d.is_empty() || d.starts_with('0') || d.len() > 9 || !d.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    d.parse::<i64>().ok().filter(|n| *n >= 2)
}

/// Cột số nguyên trỏ tới người dùng mà không khai khoá ngoại (đoán theo tên).
fn is_user_ref(col: &str) -> bool {
    const NAMES: &[&str] = &[
        "user_id",
        "created_by",
        "created_by_id",
        "updated_by",
        "assigned_to",
        "actor_user_id",
        "recipient_id",
        "invited_by",
        "accepted_user_id",
        "opened_by",
        "closed_by",
        "author_id",
        "manager_id",
        "decided_by",
        "owner_user_id",
        "uploaded_by",
        "sender_id",
    ];
    NAMES.iter().any(|n| col == *n || col.ends_with(&format!("_{n}")))
}

/// Một schema đã chép.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyImport {
    pub schema: String,
    pub org_id: i64,
    /// Số dòng đã chép theo bảng.
    pub rows: BTreeMap<String, u64>,
}

/// Bảng toàn cục: không chép theo bảng mà xử lý riêng (người dùng) hoặc bỏ qua.
const SKIP_TABLES: &[&str] = &[
    "_prisma_migrations",
    "users",
    "user_identities",
    "login_challenges",
    "oauth_clients",
];

/// Chép mọi schema `c_N` (bản đa công ty cũ) vào bảng chung với `org_id = N`, rồi đổi tên schema thành `legacy_c_N`
/// (giữ nguyên dữ liệu gốc, không xoá). Mỗi schema một giao dịch.
///
/// - Người dùng: email đã có ⇒ dùng tài khoản đó; chưa có ⇒ tạo mới. Thành viên tổ chức N theo vai trò trong schema.
/// - Id của mọi bảng có cột `id` số được cộng thêm độ lệch (max id hiện có) để không trùng; cột khoá ngoại (khai trong DB)
///   và cột trỏ người dùng (đoán theo tên) được đổi theo. Id nằm trong JSON (cài đặt, trường tuỳ biến) KHÔNG được đổi.
/// - Cần superuser (`session_replication_role = replica` để chép không theo thứ tự khoá ngoại, không chạy trigger).
/// - Schema `c_N` chưa migrate tới [`LAST_SCHEMA_PER_COMPANY_MIGRATION`] ⇒ lỗi (chạy binary cũ để migrate trước).
pub async fn import_legacy_schemas(conn: &mut PgConnection) -> Result<Vec<LegacyImport>, MigrateError> {
    let schemas: Vec<String> = sqlx::query_scalar(
        "SELECT nspname::text FROM pg_namespace WHERE nspname ~ '^c_[1-9][0-9]*$' ORDER BY length(nspname), nspname",
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::new();
    for schema in schemas {
        let Some(org_id) = legacy_org_id(&schema) else { continue };
        let have: Option<String> = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT max(migration_name COLLATE \"C\")::text FROM \"{schema}\"._prisma_migrations \
             WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
        )))
        .fetch_one(&mut *conn)
        .await
        .map_err(|e| other(format!("{schema}: không đọc được _prisma_migrations: {e}")))?;
        if have.as_deref().is_none_or(|h| h < LAST_SCHEMA_PER_COMPANY_MIGRATION) {
            return Err(other(format!(
                "{schema}: mới migrate tới {}, cần {LAST_SCHEMA_PER_COMPANY_MIGRATION} trước khi chép sang bảng chung \
                 (chạy `trinity migrate --companies` của bản trước)",
                have.unwrap_or_else(|| "(chưa có)".to_owned())
            )));
        }
        sqlx::raw_sql("BEGIN").execute(&mut *conn).await?;
        match import_one(conn, &schema, org_id).await {
            Ok(rows) => {
                sqlx::raw_sql("COMMIT").execute(&mut *conn).await?;
                out.push(LegacyImport { schema, org_id, rows });
            }
            Err(e) => {
                let _ = sqlx::raw_sql("ROLLBACK").execute(&mut *conn).await;
                return Err(other(format!("{schema}: chép sang bảng chung lỗi: {e}")));
            }
        }
    }
    Ok(out)
}

async fn columns(conn: &mut PgConnection, schema: &str, table: &str) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT column_name::text FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2
          AND is_generated = 'NEVER' ORDER BY ordinal_position",
    )
    .bind(schema)
    .bind(table)
    .fetch_all(&mut *conn)
    .await
}

async fn import_one(conn: &mut PgConnection, schema: &str, org_id: i64) -> Result<BTreeMap<String, u64>, MigrateError> {
    let s = format!("\"{schema}\"");
    sqlx::raw_sql(AssertSqlSafe(format!(
        "SET LOCAL session_replication_role = replica;
         SELECT set_config('app.platform', 'on', true), set_config('app.org_id', '{org_id}', true);"
    )))
    .execute(&mut *conn)
    .await?;
    // Tổ chức N (bản cũ ghi ở platform.companies; migration 0035 đã chép nếu có).
    sqlx::query(AssertSqlSafe(format!(
        "INSERT INTO public.orgs (id, name) VALUES ($1, coalesce(
            (SELECT nullif(btrim(value), '') FROM {s}.settings WHERE key = 'company_name'), 'Công ty ' || $1::text))
         ON CONFLICT (id) DO NOTHING"
    )))
    .bind(org_id)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "SELECT setval(pg_get_serial_sequence('public.orgs', 'id'), GREATEST((SELECT max(id) FROM public.orgs), 1))",
    )
    .execute(&mut *conn)
    .await?;

    // Người dùng: ánh xạ id cũ → id trong bảng chung.
    sqlx::raw_sql(
        "CREATE TEMP TABLE IF NOT EXISTS trinity_user_map (old_id int PRIMARY KEY, new_id int NOT NULL) ON COMMIT DROP;
         TRUNCATE trinity_user_map;",
    )
    .execute(&mut *conn)
    .await?;
    let user_cols: Vec<String> = columns(conn, schema, "users")
        .await?
        .into_iter()
        .filter(|c| c != "id" && c != "team_id" && c != "manager_id")
        .collect();
    let public_user_cols: BTreeSet<String> = columns(conn, "public", "users").await?.into_iter().collect();
    let ucols: Vec<&String> = user_cols.iter().filter(|c| public_user_cols.contains(*c)).collect();
    let list = ucols.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(", ");
    sqlx::raw_sql(AssertSqlSafe(format!(
        "INSERT INTO trinity_user_map (old_id, new_id)
           SELECT o.id, p.id FROM {s}.users o JOIN public.users p ON lower(p.email) = lower(o.email);
         WITH fresh AS (
           SELECT o.id, {list} FROM {s}.users o WHERE NOT EXISTS (SELECT 1 FROM trinity_user_map m WHERE m.old_id = o.id)
         ), ins AS (
           INSERT INTO public.users ({list}) SELECT {list} FROM fresh RETURNING id, email
         )
         INSERT INTO trinity_user_map (old_id, new_id) SELECT f.id, ins.id FROM fresh f JOIN ins ON ins.email = f.email;"
    )))
    .execute(&mut *conn)
    .await?;
    let mut rows: BTreeMap<String, u64> = BTreeMap::new();
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM trinity_user_map")
        .fetch_one(&mut *conn)
        .await?;
    rows.insert("users".to_owned(), u64::try_from(n).unwrap_or(0));

    // Bảng có trong cả hai phía (user_invitations cũ = org_invitations).
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT table_name::text FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY 1",
    )
    .bind(schema)
    .fetch_all(&mut *conn)
    .await?;
    let target = |t: &str| {
        if t == "user_invitations" {
            "org_invitations".to_owned()
        } else {
            t.to_owned()
        }
    };
    let mut plan: Vec<(String, String)> = Vec::new();
    for t in &tables {
        if SKIP_TABLES.contains(&t.as_str()) {
            continue;
        }
        let dest = target(t);
        let ok: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'org_id')",
        )
        .bind(&dest)
        .fetch_one(&mut *conn)
        .await?;
        if ok {
            plan.push((t.clone(), dest));
        }
    }
    // Độ lệch id của từng bảng đích (bảng có cột id số).
    let mut offset: BTreeMap<String, i64> = BTreeMap::new();
    for (_, dest) in &plan {
        let int_id: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1
               AND column_name = 'id' AND data_type IN ('integer', 'bigint'))",
        )
        .bind(dest)
        .fetch_one(&mut *conn)
        .await?;
        if int_id {
            let m: i64 = sqlx::query_scalar(AssertSqlSafe(format!(
                "SELECT coalesce(max(id), 0)::bigint FROM public.\"{dest}\""
            )))
            .fetch_one(&mut *conn)
            .await?;
            offset.insert(dest.clone(), m);
        }
    }
    offset.insert("users".to_owned(), 0);
    for (src, dest) in &plan {
        // Khoá ngoại một cột của bảng đích: cột → bảng được trỏ.
        let fks: Vec<(String, String)> = sqlx::query_as(
            "SELECT a.attname::text, cf.relname::text
               FROM pg_constraint c
               JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
               JOIN pg_class cf ON cf.oid = c.confrelid
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
              WHERE c.contype = 'f' AND n.nspname = 'public' AND cl.relname = $1 AND array_length(c.conkey, 1) = 1",
        )
        .bind(dest)
        .fetch_all(&mut *conn)
        .await?;
        let fk: BTreeMap<String, String> = fks.into_iter().collect();
        let dest_cols: BTreeSet<String> = columns(conn, "public", dest).await?.into_iter().collect();
        let ints: BTreeSet<String> = sqlx::query_scalar(
            "SELECT column_name::text FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1 AND data_type IN ('integer', 'bigint', 'smallint')",
        )
        .bind(dest)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect();
        // Kiểu enum là kiểu riêng của từng schema (`c_N."X"` khác `public."X"`): ép qua text.
        let enums: BTreeMap<String, String> = sqlx::query_as(
            "SELECT column_name::text, udt_name::text FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1 AND data_type = 'USER-DEFINED'",
        )
        .bind(dest)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect();
        let mut ins = Vec::new();
        let mut sel = Vec::new();
        for c in columns(conn, schema, src).await? {
            let dcol = if src == "user_invitations" && c == "created_by" {
                "invited_by".to_owned()
            } else {
                c.clone()
            };
            if dcol == "org_id" || !dest_cols.contains(&dcol) {
                continue;
            }
            let qc = format!("o.\"{c}\"");
            let int = ints.contains(&dcol);
            let expr = if !int {
                qc
            } else if dcol == "id" && offset.contains_key(dest) {
                format!("{qc} + {}", offset[dest])
            } else if let Some(r) = fk.get(&dcol).filter(|r| *r != "orgs") {
                if r == "users" {
                    format!("(SELECT m.new_id FROM trinity_user_map m WHERE m.old_id = {qc})")
                } else if let Some(off) = offset.get(r.as_str()) {
                    format!("{qc} + {off}")
                } else {
                    qc
                }
            } else if is_user_ref(&dcol) {
                format!("coalesce((SELECT m.new_id FROM trinity_user_map m WHERE m.old_id = {qc}), {qc})")
            } else {
                qc
            };
            let expr = match enums.get(&dcol) {
                Some(t) => format!("({expr})::text::public.\"{t}\""),
                None => expr,
            };
            ins.push(format!("\"{dcol}\""));
            sel.push(expr);
        }
        let sql = format!(
            "INSERT INTO public.\"{dest}\" (org_id, {}) SELECT {org_id}, {} FROM {s}.\"{src}\" o",
            ins.join(", "),
            sel.join(", ")
        );
        let n = sqlx::query(AssertSqlSafe(sql))
            .execute(&mut *conn)
            .await?
            .rows_affected();
        rows.insert(dest.clone(), n);
    }
    // Sequence của bảng chung đuổi kịp id vừa chép.
    for dest in offset.keys().filter(|d| *d != "users") {
        sqlx::query(AssertSqlSafe(format!(
            "SELECT setval(pg_get_serial_sequence('public.\"{dest}\"', 'id'), GREATEST((SELECT max(id) FROM public.\"{dest}\"), 1))"
        )))
        .execute(&mut *conn)
        .await
        .ok();
    }
    // Thành viên: Quản trị = vai trò hệ thống trong schema cũ; chủ = owner_user_id hoặc Quản trị id nhỏ nhất. Trạng thái
    // khoá/xoá và nhóm của người dùng cũ thành trạng thái của tư cách thành viên (migration 0036).
    let team_expr = match offset.get("teams") {
        Some(off) if columns(conn, schema, "users").await?.iter().any(|c| c == "team_id") => {
            format!("o.team_id + {off}")
        }
        _ => "NULL::int".to_owned(),
    };
    sqlx::raw_sql(AssertSqlSafe(format!(
        "WITH admins AS (
           SELECT DISTINCT ur.user_id FROM {s}.user_roles ur JOIN {s}.roles r ON r.id = ur.role_id WHERE r.is_system
         ), owner AS (
           SELECT coalesce(
             (SELECT id FROM {s}.users WHERE id::text = (SELECT btrim(value) FROM {s}.settings WHERE key = 'owner_user_id')
                AND status = 'active' AND deleted_at IS NULL),
             (SELECT min(u.id) FROM {s}.users u JOIN admins a ON a.user_id = u.id WHERE u.status = 'active' AND u.deleted_at IS NULL),
             (SELECT min(id) FROM {s}.users WHERE status = 'active' AND deleted_at IS NULL)) AS id
         )
         INSERT INTO public.org_members (org_id, user_id, role, joined_at, status, removed_at, team_id)
         SELECT {org_id}, m.new_id,
                CASE WHEN o.id = (SELECT id FROM owner) THEN 'owner'
                     WHEN o.id IN (SELECT user_id FROM admins) THEN 'admin' ELSE 'member' END,
                o.created_at,
                CASE WHEN o.id = (SELECT id FROM owner) OR o.status = 'active' THEN 'active' ELSE 'locked' END,
                CASE WHEN o.id = (SELECT id FROM owner) THEN NULL ELSE o.deleted_at END,
                {team_expr}
           FROM {s}.users o JOIN trinity_user_map m ON m.old_id = o.id
         ON CONFLICT (org_id, user_id) DO NOTHING;
         -- Khoá/xoá chỉ nằm ở tư cách thành viên (0036): tài khoản chép sang luôn hoạt động.
         UPDATE public.users SET status = 'active', deleted_at = NULL
          WHERE id IN (SELECT new_id FROM trinity_user_map) AND (status <> 'active' OR deleted_at IS NOT NULL);"
    )))
    .execute(&mut *conn)
    .await?;
    // Mã KH/DL/CV theo tổ chức, định tuyến Page/OA/slug.
    for seq in ["contacts_code_seq", "deals_code_seq", "kanban_cards_code_seq"] {
        let exists: bool = sqlx::query_scalar(AssertSqlSafe(format!("SELECT to_regclass('{s}.{seq}') IS NOT NULL")))
            .fetch_one(&mut *conn)
            .await?;
        if exists {
            sqlx::query(AssertSqlSafe(format!(
                "INSERT INTO public.org_counters (org_id, name, value)
                 SELECT {org_id}, '{seq}', CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM {s}.{seq}
                 ON CONFLICT (org_id, name) DO UPDATE SET value = GREATEST(public.org_counters.value, EXCLUDED.value)"
            )))
            .execute(&mut *conn)
            .await?;
        }
    }
    sqlx::raw_sql(AssertSqlSafe(format!(
        "INSERT INTO public.org_routes (kind, external_id, org_id) SELECT DISTINCT 'facebook_page', page_id, {org_id} FROM {s}.facebook_pages ON CONFLICT DO NOTHING;
         INSERT INTO public.org_routes (kind, external_id, org_id) SELECT DISTINCT 'zalo_oa', oa_id, {org_id} FROM {s}.zalo_oa_connections ON CONFLICT DO NOTHING;
         ALTER SCHEMA {s} RENAME TO \"legacy_{schema}\";"
    )))
    .execute(&mut *conn)
    .await?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gốc crate lúc CHẠY: cargo đặt `CARGO_MANIFEST_DIR` khi chạy test. Không nhúng lúc biên dịch, vì các worktree dùng chung
    /// `CARGO_TARGET_DIR` có thể dùng lại tệp thực thi do worktree khác biên dịch (đọc nhầm hợp đồng/migration của cây kia).
    fn manifest_dir() -> String {
        std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| env!("CARGO_MANIFEST_DIR").to_owned())
    }

    #[test]
    fn nhung_giong_tung_byte_thu_muc() {
        let dir = std::path::Path::new(&manifest_dir()).join("../../prisma/migrations");
        let on_disk = pm::read_migrations_dir(&dir).unwrap();
        let embedded = embedded_migrations();
        assert_eq!(embedded.len(), on_disk.len());
        for (a, b) in embedded.iter().zip(&on_disk) {
            assert_eq!(a.name, b.name);
            assert_eq!(a.script.as_bytes(), b.script.as_bytes(), "{}", a.name);
            assert_eq!(a.checksum(), b.checksum());
        }
        assert_eq!(latest_embedded(), LATEST_MIGRATION);
    }

    #[test]
    fn ten_schema_cu_va_cot_nguoi_dung() {
        assert_eq!(legacy_org_id("c_2"), Some(2));
        assert_eq!(legacy_org_id("c_17"), Some(17));
        for bad in ["public", "c_", "c_02", "c_x", "legacy_c_2", "c_1"] {
            assert_eq!(legacy_org_id(bad), None, "{bad}");
        }
        assert!(is_user_ref("created_by") && is_user_ref("assigned_to") && is_user_ref("recipient_id"));
        assert!(!is_user_ref("contact_id") && !is_user_ref("id"));
    }
}
