//! M20 qua HTTP (router K14 thật, quyền thật, Postgres thật). `public` đã migrate bằng Prisma:
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/trinity_<tên> cargo test -p mod-reports --test reports_http -- --ignored --test-threads=1`
//! Test tự tạo và xoá user/vai trò 9601..9699 và mọi dòng gắn nhãn `m20`; các khoá `settings` mà test đổi được khôi phục
//! đúng như trước khi chạy.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use mod_reports::cache::{DASHBOARD_PREFIX, ReadCache};
use mod_reports::{Ctx, api_router};
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use tokio::sync::OnceCell;
use tower::ServiceExt;
use trinity_auth::jwt::{self, Claims};
use trinity_auth::{Authenticator, Security};
use trinity_db::platform::Platform;
use trinity_db::{CompanyRef, Db, DbConfig};
use trinity_http::router::AccessDeps;

const JWT: &str = "m20-jwt-secret-0123456789abcdef0123456789abcdef";
const SETTING_KEYS: &str = "'org_features', 'online_store', 'org_plan', 'setup_status'";

fn url() -> String {
    std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL")
}

async fn exec(sql: &str) {
    let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(&mut c)
        .await
        .expect(sql);
}

async fn scalar<T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin>(
    sql: &str,
) -> T {
    let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
    sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut c)
        .await
        .expect(sql)
}

struct App {
    router: Router,
    ctx: Arc<Ctx>,
}

async fn app() -> App {
    let db = Db::connect(&DbConfig::new(url())).await.unwrap();
    let security = Security::new(db.clone(), Platform::new(&db), false);
    let ctx = Arc::new(Ctx {
        db: db.clone(),
        cache: ReadCache::new(false),
    });
    let deps = Arc::new(AccessDeps {
        auth: Arc::new(Authenticator::new(security, JWT, &[])),
        features: None,
        guards: Default::default(),
    });
    let (router, table) = api_router(deps).into_parts();
    assert_eq!(table.len(), 20);
    App {
        router: router.with_state(ctx.clone()),
        ctx,
    }
}

fn token(user: i32) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    jwt::sign(
        &Claims::access(i64::from(user), &format!("u{user}@m20.test"), None, None, now),
        JWT,
    )
    .unwrap()
}

struct Res {
    status: StatusCode,
    body: Value,
}

async fn get(app: &App, path: &str, user: Option<i32>) -> Res {
    let mut b = Request::builder().method("GET").uri(path);
    if let Some(u) = user {
        b = b.header("authorization", format!("Bearer {}", token(u)));
    }
    let resp = app
        .router
        .clone()
        .oneshot(b.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = resp.status();
    let raw = axum::body::to_bytes(resp.into_body(), 16 << 20).await.unwrap();
    Res {
        status,
        body: serde_json::from_slice(&raw).unwrap_or(Value::Null),
    }
}

async fn ok(app: &App, path: &str, user: i32) -> Value {
    let r = get(app, path, Some(user)).await;
    assert_eq!(r.status, 200, "{path}: {:?}", r.body);
    r.body
}

const ADMIN: i32 = 9601; // reports.overview all, contacts.view all, kênh, trang bán hàng
const DIR: i32 = 9602; // reports.overview + contacts.view subtree; quản lý của LEAD
const LEAD: i32 = 9603; // quản lý của SALE_A và SALE_B
const SALE_A: i32 = 9604; // reports.overview + contacts.view own
const SALE_B: i32 = 9605;
const OUT: i32 = 9606; // ngoài cây của DIR
const NONE: i32 = 9607; // không quyền
const OV_ONLY: i32 = 9608; // reports.overview all, KHÔNG contacts.view
const HIDDEN: i32 = 9609; // reports.overview own, KHÔNG contacts.view

static SNAP: OnceCell<Vec<(String, String)>> = OnceCell::const_new();

async fn restore_settings() {
    let snap = SNAP
        .get_or_init(|| async {
            let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
            sqlx::query_as(AssertSqlSafe(format!(
                "SELECT key, value FROM settings WHERE key IN ({SETTING_KEYS})"
            )))
            .fetch_all(&mut c)
            .await
            .unwrap()
        })
        .await;
    exec(&format!("DELETE FROM settings WHERE key IN ({SETTING_KEYS})")).await;
    for (k, v) in snap {
        exec(&format!(
            "INSERT INTO settings (key, value, updated_at) VALUES ('{k}', '{}', now())",
            v.replace('\'', "''")
        ))
        .await;
    }
}

async fn set_setting(k: &str, v: &str) {
    exec(&format!(
        "INSERT INTO settings (key, value, updated_at) VALUES ('{k}', '{}', now()) ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value",
        v.replace('\'', "''")
    ))
    .await;
}

async fn teardown() {
    exec(
        "DELETE FROM kanban_boards WHERE name LIKE 'm20%';
          DELETE FROM deals WHERE title LIKE 'm20%';
          DELETE FROM activities WHERE action = 'm20';
          DELETE FROM contacts WHERE phone LIKE 'm20-%';
          DELETE FROM facebook_comments WHERE page_id = 'm20-page';
          DELETE FROM facebook_messages WHERE conversation_id IN (SELECT id FROM facebook_conversations WHERE page_id = 'm20-page');
          DELETE FROM facebook_conversations WHERE page_id = 'm20-page';
          DELETE FROM facebook_pages WHERE page_id = 'm20-page';
          DELETE FROM social_post_targets WHERE post_id IN (SELECT id FROM social_posts WHERE content LIKE 'm20%');
          DELETE FROM social_posts WHERE content LIKE 'm20%';
          DELETE FROM facebook_broadcasts WHERE name LIKE 'm20%';
          DELETE FROM facebook_chat_links WHERE code LIKE 'm20%';
          DELETE FROM social_accounts WHERE external_id = 'm20-page';
          DELETE FROM zalo_oa_messages WHERE thread_id IN (SELECT id FROM zalo_oa_threads WHERE oa_id = 'm20-oa');
          DELETE FROM zalo_oa_threads WHERE oa_id = 'm20-oa';
          DELETE FROM zalo_oa_connections WHERE oa_id = 'm20-oa';
          DELETE FROM store_orders WHERE code LIKE 'm20-%';
          DELETE FROM org_members WHERE user_id BETWEEN 9601 AND 9699;
          DELETE FROM users WHERE id BETWEEN 9601 AND 9699",
    )
    .await;
    restore_settings().await;
}

async fn setup() {
    teardown().await;
    // Kênh do bộ test khác (Facebook, Zalo) để lại trên cùng DB làm sai phần "kênh đã nối".
    exec("TRUNCATE facebook_pages, zalo_oa_connections, social_accounts CASCADE").await;
    // DIR → LEAD → {SALE_A, SALE_B}; OUT đứng riêng.
    for (id, name, _mgr) in [
        (ADMIN, "M20 Admin", "NULL"),
        (DIR, "M20 Giám đốc", "NULL"),
        (LEAD, "M20 Trưởng nhóm", "9602"),
        (SALE_A, "M20 An", "9603"),
        (SALE_B, "M20 Bình", "9603"),
        (OUT, "M20 Ngoài", "NULL"),
        (NONE, "M20 Không quyền", "NULL"),
        (OV_ONLY, "M20 Chỉ tổng quan", "NULL"),
        (HIDDEN, "M20 Ẩn khách", "NULL"),
    ] {
        exec(&format!("INSERT INTO users (id, email, password_hash, full_name, updated_at) VALUES ({id}, 'u{id}@m20.test', 'x', '{name}', now())")).await;
    }
    exec("INSERT INTO org_members (org_id, user_id, role) SELECT trinity_org_id(), u, CASE WHEN u = 9601 THEN 'admin' ELSE 'member' END FROM unnest(ARRAY[9601, 9602, 9603, 9604, 9605, 9606, 9607, 9608, 9609]) AS u ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role").await;
}

/// Khách, thương vụ, hoạt động và thẻ Kanban của các ca đo (ngày hôm nay/hôm qua tính theo `now()` của DB).
async fn seed_work() -> (i32, i32) {
    exec(
        "INSERT INTO contacts (phone, full_name, assigned_to, created_at, updated_at, reminder_at, reminder_notes) VALUES
           ('m20-1', 'Khách M20 một', 9604, now(), now(), now(), '  gọi lại  '),
           ('m20-2', 'Khách M20 hai', 9604, now(), now(), NULL, NULL),
           ('m20-3', 'Khách M20 ba', 9605, now(), now(), NULL, NULL),
           ('m20-4', 'Khách M20 bốn', 9604, now() - interval '1 day', now(), NULL, NULL),
           ('m20-5', 'Khách M20 năm', 9606, now(), now(), NULL, NULL);
         INSERT INTO contacts (phone, full_name, assigned_to, created_at, updated_at, reminder_at, reminder_notes)
           VALUES ('m20-6', 'Khách bí mật', 9609, now(), now(), now(), 'ghi chú riêng');
         INSERT INTO deals (title, assigned_to, created_by, updated_at, value, status, won_at) VALUES
           ('m20 mở', 9604, 9604, now(), 1000, 'open', NULL),
           ('m20 thắng', 9604, 9604, now(), 5000000, 'won', now()),
           ('m20 thua', 9604, 9604, now(), 700, 'lost', NULL);
         INSERT INTO activities (action, created_by, created_at) VALUES ('m20', 9604, now()), ('m20', 9604, now()), ('m20', 9604, now() - interval '1 day')",
    )
    .await;
    let c1: i32 = scalar("SELECT id FROM contacts WHERE phone = 'm20-1'").await;
    let board: i32 = scalar("INSERT INTO kanban_boards (name) VALUES ('m20 bảng') RETURNING id").await;
    let col: i32 = scalar(&format!(
        "INSERT INTO kanban_columns (board_id, name, position) VALUES ({board}, 'Cần làm', 1) RETURNING id"
    ))
    .await;
    let card = |b: i32, c: i32, title: &str, assignee: i32, due: &str, done: &str| {
        format!(
            "INSERT INTO kanban_cards (board_id, column_id, title, assignee_id, due_at, completed_at, position, created_by, contact_id) VALUES ({b}, {c}, '{title}', {assignee}, {due}, {done}, 1, {assignee}, {c1}) RETURNING id"
        )
    };
    let a: i32 = scalar(&card(
        board,
        col,
        "m20 quá hạn",
        9604,
        "now() - interval '1 day'",
        "NULL",
    ))
    .await;
    let b: i32 = scalar(&card(board, col, "m20 hôm nay", 9604, "now()", "NULL")).await;
    let _done: i32 = scalar(&card(board, col, "m20 xong", 9604, "now()", "now()")).await;
    let d: i32 = scalar(&card(board, col, "m20 của B", 9605, "now() - interval '1 day'", "NULL")).await;
    // Người thực hiện qua bảng phụ thay vì cột `assignee_id`.
    let e: i32 = scalar(&format!("INSERT INTO kanban_cards (board_id, column_id, title, due_at, position, created_by) VALUES ({board}, {col}, 'm20 phụ', now(), 1, 9605) RETURNING id")).await;
    exec(&format!(
        "INSERT INTO kanban_card_assignees (card_id, user_id) VALUES ({e}, 9604)"
    ))
    .await;
    let _ = (b, d);
    (a, e)
}

fn today_vn() -> String {
    // chỉ để dựng truy vấn; lấy từ DB nên không phụ thuộc múi giờ máy chạy test
    String::new()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn tong_quan_va_so_voi_ky_truoc() {
    setup().await;
    seed_work().await;
    let a = app().await;
    let day: String = scalar("SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')").await;
    let _ = today_vn();
    // Mọi thành viên (member hay admin) thấy số liệu toàn tổ chức: 5 khách mới hôm nay (m20-1, 2, 3, 5, 6), hôm qua 1.
    for user in [DIR, SALE_A, ADMIN] {
        let o = ok(
            &a,
            &format!("/api/v1/reports/overview?date_from={day}&date_to={day}"),
            user,
        )
        .await;
        assert_eq!(o["scope_label"], "Toàn công ty");
        assert_eq!(
            o["new_customers"],
            json!({ "current": 5, "previous": 1, "delta_abs": 4, "delta_pct": 400 }),
            "user {user}"
        );
        assert_eq!(
            o["activities"],
            json!({ "current": 2, "previous": 1, "delta_abs": 1, "delta_pct": 100 })
        );
    }
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn dashboard_overview_loc_va_cache() {
    setup().await;
    seed_work().await;
    let a = app().await;
    let p = "/api/v1/reports/dashboard-overview";
    let o = ok(&a, p, DIR).await;
    assert_eq!(o["scope_label"], "toàn hệ thống");
    assert_eq!(o["months"].as_array().unwrap().len(), 6);
    // Số liệu toàn tổ chức: cả 6 khách (m20-1..6), kể cả khách của người ngoài nhóm.
    assert_eq!(o["customers"]["total"], 6);
    assert_eq!(o["customers"]["new_this_month"], json!(o["customers_by_month"][5]));
    assert_eq!(o["deal_status"], json!({ "open": 1, "won": 1, "lost": 1 }));
    assert_eq!(o["opportunities"]["open"], 1);
    assert_eq!(o["revenue"]["this_month"], 5_000_000);
    assert_eq!(o["revenue_by_month"][5], 5_000_000);
    assert_eq!(o["revenue_by_month"][0], Value::Null);

    // Cache 5 phút: thêm khách sau lần đầu, vẫn trả số cũ.
    exec("INSERT INTO contacts (phone, full_name, assigned_to, updated_at) VALUES ('m20-7', 'thêm', 9604, now())")
        .await;
    assert_eq!(ok(&a, p, DIR).await["customers"]["total"], 6);
    // Ghi dữ liệu gọi `invalidate_prefix("dashboard:")` (tiến trình khác nhận qua NOTIFY `cache`): số liệu mới hiện ngay.
    let mut conn = trinity_db::testing::connect_org1(&url()).await.unwrap();
    a.ctx
        .cache
        .invalidate_prefix(&mut conn, CompanyRef::DEFAULT, DASHBOARD_PREFIX)
        .await
        .unwrap();
    assert_eq!(ok(&a, p, DIR).await["customers"]["total"], 7);
    // Mã ngoài miền i32 không phải người dùng nào ⇒ khớp rỗng (không lỗi 500).
    let big = ok(&a, &format!("{p}?user_id=99999999999"), DIR).await;
    assert_eq!(
        (big["customers"]["total"].clone(), big["scope_label"].clone()),
        (json!(0), json!("theo bộ lọc"))
    );
    let t = ok(&a, "/api/v1/reports/dashboard-tasks?user_id=99999999999", DIR).await;
    assert_eq!(t["total"], 0);

    // Bộ lọc nhân viên: mọi thành viên dùng được.
    let f = ok(&a, &format!("{p}?user_id={SALE_B}"), DIR).await;
    assert_eq!(
        (f["scope_label"].clone(), f["customers"]["total"].clone()),
        (json!("theo bộ lọc"), json!(1))
    );
    let out = ok(&a, &format!("{p}?user_id={OUT}"), DIR).await;
    assert_eq!(out["customers"]["total"], 1); // m20-5 giao cho OUT
    assert_eq!(out["revenue"]["this_month"], Value::Null);
    // `team_lead_id`/`dept_head_id` không còn tác dụng (không còn cây quản lý): không lọc.
    let team = ok(&a, &format!("{p}?team_lead_id={LEAD}"), DIR).await;
    assert_eq!(
        (team["scope_label"].clone(), team["customers"]["total"].clone()),
        (json!("toàn hệ thống"), json!(7))
    );
    let both = ok(&a, &format!("{p}?dept_head_id={DIR}&user_id={SALE_A}"), DIR).await;
    assert_eq!(both["customers"]["total"], 4); // m20-1, 2, 4 và m20-7

    // Member cũng lọc được theo nhân viên khác.
    let own = ok(&a, &format!("{p}?user_id={SALE_B}"), SALE_A).await;
    assert_eq!(
        (own["scope_label"].clone(), own["customers"]["total"].clone()),
        (json!("theo bộ lọc"), json!(1))
    );
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn viec_can_lam_hom_nay() {
    setup().await;
    let (card_a, card_e) = seed_work().await;
    let a = app().await;
    let p = "/api/v1/reports/dashboard-tasks";
    // SALE_A: thẻ quá hạn + thẻ hôm nay + thẻ qua bảng phụ + lịch hẹn của m20-1 (thẻ đã xong bị loại).
    let t = ok(&a, p, SALE_A).await;
    assert_eq!(
        (t["total"].clone(), t["due_today"].clone(), t["overdue"].clone()),
        (json!(4), json!(3), json!(1))
    );
    let items = t["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert_eq!(items[0]["key"], format!("k{card_a}"));
    assert_eq!(
        (items[0]["kind"].clone(), items[0]["overdue"].clone()),
        (json!("kanban"), json!(true))
    );
    assert!(items.iter().any(|i| i["key"] == format!("k{card_e}")));
    let rem = items.iter().find(|i| i["kind"] == "reminder").unwrap();
    assert_eq!(
        (rem["title"].clone(), rem["contact_name"].clone()),
        (json!("gọi lại"), json!("Khách M20 một"))
    );
    assert!(rem["due_at"].as_str().unwrap().ends_with('Z'));
    let kanban = items.iter().find(|i| i["key"] == format!("k{card_a}")).unwrap();
    assert_eq!(kanban["contact_name"], "Khách M20 một");
    // Mọi thành viên lọc được theo nhân viên; `dept_head_id`/`team_lead_id` không còn tác dụng (không còn cây quản lý).
    assert_eq!(ok(&a, &format!("{p}?user_id={SALE_B}"), SALE_A).await["total"], 1);
    assert_eq!(ok(&a, p, DIR).await["total"], 0);
    assert_eq!(ok(&a, &format!("{p}?user_id={SALE_B}"), DIR).await["total"], 1);
    assert_eq!(ok(&a, &format!("{p}?dept_head_id={DIR}"), DIR).await["total"], 0);
    assert_eq!(ok(&a, &format!("{p}?user_id={OUT}"), DIR).await["total"], 0);
    // Mọi thành viên thấy khách và ghi chú nhắc hẹn của tổ chức.
    let h = ok(&a, p, HIDDEN).await;
    let it = &h["items"][0];
    assert_eq!(h["total"], 1);
    let secret: i32 = scalar("SELECT id FROM contacts WHERE phone = 'm20-6'").await;
    assert_eq!(
        (
            it["key"].clone(),
            it["id"].clone(),
            it["title"].clone(),
            it["contact_id"].clone(),
            it["contact_name"].clone()
        ),
        (
            json!(format!("c{secret}")),
            json!(secret),
            json!("ghi chú riêng"),
            json!(secret),
            json!("Khách bí mật")
        )
    );
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn chi_so_hom_nay_va_xu_huong() {
    setup().await;
    seed_work().await;
    let a = app().await;
    let day: String = scalar("SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD')").await;
    let s = ok(&a, "/api/v1/reports/dashboard-stats-today", DIR).await;
    assert_eq!(
        s,
        json!({ "interest_total": 5, "interest_yesterday": 1, "team_size": null, "scope_label": "Toàn công ty" })
    );
    // Mọi thành viên thấy cùng số liệu toàn tổ chức.
    let s = ok(&a, "/api/v1/reports/dashboard-stats-today", OV_ONLY).await;
    assert_eq!(
        s,
        json!({ "interest_total": 5, "interest_yesterday": 1, "team_size": null, "scope_label": "Toàn công ty" })
    );
    let t = ok(&a, "/api/v1/reports/dashboard-trend-14d", DIR).await;
    let days = t["days"].as_array().unwrap();
    assert_eq!((days.len(), days[13].clone()), (14, json!(day)));
    let series = t["series"]["interest"].as_array().unwrap();
    assert_eq!(
        (series.len(), series[13].clone(), series[12].clone(), series[0].clone()),
        (14, json!(5), json!(1), json!(0))
    );
    // Mọi thành viên thấy cùng chuỗi toàn tổ chức.
    assert_eq!(
        ok(&a, "/api/v1/reports/dashboard-trend-14d", OV_ONLY).await["series"],
        t["series"]
    );
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn kenh_da_ket_noi() {
    setup().await;
    let a = app().await;
    let p = "/api/v1/reports/dashboard-channels";
    // Hệ thống chưa dựng quy trình: các module kênh đang tắt ⇒ không trả kênh nào.
    set_setting("setup_status", "chua_dung").await;
    assert_eq!(ok(&a, p, ADMIN).await, json!({ "channels": [], "available": [] }));
    set_setting("setup_status", "da_dung").await;
    set_setting("org_features", r#"{"online_store":true}"#).await;
    // Chưa nối gì: gợi ý "Nối thêm" theo thứ tự cố định (trang bán hàng chưa có slug).
    let r = ok(&a, p, ADMIN).await;
    let kinds: Vec<&str> = r["available"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["kind"].as_str().unwrap())
        .collect();
    assert_eq!(
        (r["channels"].clone(), kinds),
        (json!([]), vec!["facebook_page", "zalo_oa", "social", "store"])
    );

    exec(
        "INSERT INTO facebook_pages (page_id, name, token_enc, token_status, subscribed, connected_by, contact_source_id, default_assignee_id)
           VALUES ('m20-page', 'Trang m20', 'x', 'valid', true, 9601, 1, 9601);
         INSERT INTO facebook_conversations (page_id, psid) VALUES ('m20-page', 'psid-m20');
         INSERT INTO facebook_comments (post_id, comment_id, page_id, commented_at) VALUES ('p', 'm20-c', 'm20-page', now());
         INSERT INTO social_accounts (network, external_id, name, access_token_enc, connected_by, status)
           VALUES ('facebook', 'm20-page', 'Trang m20', 'x', 9601, 'active');
         INSERT INTO zalo_oa_connections (oa_id, status, access_token_enc, refresh_token_enc, access_expires_at, connected_by, updated_at)
           VALUES ('m20-oa', 'active', 'x', 'x', now() + interval '1 day', 9601, now());
         INSERT INTO zalo_oa_threads (oa_id, zalo_user_id, updated_at) VALUES ('m20-oa', 'zu-m20', now());
         INSERT INTO store_orders (customer_name, customer_phone, code, total, payment_method) VALUES ('m20', '0900000000', 'm20-1', 1000, 'cod')",
    )
    .await;
    let conv: i32 = scalar("SELECT id FROM facebook_conversations WHERE page_id = 'm20-page'").await;
    let thread: i32 = scalar("SELECT id FROM zalo_oa_threads WHERE oa_id = 'm20-oa'").await;
    let post: i32 =
        scalar("INSERT INTO social_posts (content, created_by) VALUES ('m20 bài', 9601) RETURNING id").await;
    let acc: i32 = scalar("SELECT id FROM social_accounts WHERE external_id = 'm20-page'").await;
    exec(&format!(
        "INSERT INTO facebook_messages (conversation_id, mid, direction) VALUES ({conv}, 'm20-a', 'in'), ({conv}, 'm20-b', 'in'), ({conv}, 'm20-c', 'out');
         INSERT INTO zalo_oa_messages (thread_id, status, kind, direction) VALUES ({thread}, 'sent', 'text', 'in');
         INSERT INTO social_post_targets (account_id, network, post_id, status, published_at) VALUES ({acc}, 'facebook', {post}, 'published', now())"
    ))
    .await;
    set_setting(
        "online_store",
        r#"{"name":"Quán m20","slug":"m20-shop","published":true}"#,
    )
    .await;

    let r = ok(&a, p, ADMIN).await;
    assert_eq!(r["available"], json!([]));
    let ch = r["channels"].as_array().unwrap();
    let kinds: Vec<&str> = ch.iter().map(|x| x["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["facebook_page", "zalo_oa", "store"]);
    let fb = &ch[0];
    assert_eq!(
        (
            fb["name"].clone(),
            fb["state"].clone(),
            fb["note"].clone(),
            fb["today"].clone(),
            fb["posting"].clone()
        ),
        (
            json!("Trang m20"),
            json!("ok"),
            json!("Đang nhận tin · đăng bài được · 1 bình luận hôm nay"),
            json!({ "label": "tin nhắn mới", "value": 2 }),
            json!("on")
        )
    );
    assert_eq!(
        (ch[1]["state"].clone(), ch[1]["today"]["value"].clone()),
        (json!("ok"), json!(1))
    );
    assert_eq!(
        (
            ch[2]["name"].clone(),
            ch[2]["note"].clone(),
            ch[2]["today"]["value"].clone()
        ),
        (json!("Quán m20"), json!("Đang mở bán"), json!(1))
    );
    // Không lộ khoá/token.
    assert!(!r.to_string().contains("token"));

    // Page hỏng token ⇒ cần kết nối lại; tắt Page ⇒ đã tắt; member không thấy Fanpage.
    exec("UPDATE facebook_pages SET token_status = 'expired' WHERE page_id = 'm20-page'").await;
    let r = ok(&a, p, ADMIN).await;
    assert_eq!(
        (r["channels"][0]["state"].clone(), r["channels"][0]["note"].clone()),
        (json!("attention"), json!("Cần kết nối lại · 1 bình luận hôm nay"))
    );
    exec("UPDATE facebook_pages SET is_active = false WHERE page_id = 'm20-page'").await;
    assert_eq!((ok(&a, p, ADMIN).await["channels"][0]["state"].clone()), json!("off"));
    // Member thấy kênh Zalo và Cửa hàng nhưng không thấy Fanpage Facebook (chỉ Admin).
    let m = ok(&a, p, SALE_A).await;
    let kinds: Vec<&str> = m["channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["zalo_oa", "store"]);
    // Tính năng tắt theo tổ chức ⇒ nhóm kênh đó biến mất (kể cả gợi ý).
    set_setting("org_features", r#"{"online_store":true,"facebook_page":false}"#).await;
    let r = ok(&a, p, ADMIN).await;
    assert!(
        r["channels"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["kind"] != "facebook_page")
    );
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn tom_tat_marketing() {
    setup().await;
    let a = app().await;
    let p = "/api/v1/reports/marketing-summary";
    // Kỳ lạ ⇒ 400; chưa đăng nhập ⇒ 401.
    assert_eq!(get(&a, &format!("{p}?period=year"), Some(SALE_A)).await.status, 400);
    assert_eq!(get(&a, p, None).await.status, 401);
    let before = ok(&a, p, SALE_A).await;
    let n = |v: &Value, k: &str| v[k].as_i64().unwrap();
    exec(
        "INSERT INTO facebook_pages (page_id, name, token_enc, token_status, subscribed, connected_by, contact_source_id, default_assignee_id)
           VALUES ('m20-page', 'Trang m20', 'x', 'valid', true, 9601, 1, 9601);
         INSERT INTO social_posts (content, created_by, scheduled_at, status) VALUES
           ('m20 hẹn', 9601, now(), 'scheduled'), ('m20 huỷ', 9601, now(), 'cancelled');
         INSERT INTO facebook_broadcasts (name, page_id, text, status, created_by) VALUES
           ('m20 gửi', 'm20-page', 'x', 'sending', 9601), ('m20 xong', 'm20-page', 'x', 'done', 9601);
         INSERT INTO facebook_chat_links (code, name, page_id, clicks, created_by, updated_at) VALUES ('m20-qr', 'QR m20', 'm20-page', 7, 9601, now())",
    )
    .await;
    let page: i32 = scalar("SELECT id FROM facebook_pages WHERE page_id = 'm20-page'").await;
    exec(&format!(
        "INSERT INTO contacts (phone, full_name, created_at, updated_at, source_channel, source_page_id) VALUES
           ('m20-mk1', 'Khách Page', now(), now(), 'facebook', {page}),
           ('m20-mk2', 'Khách Page 2', now(), now(), 'facebook', {page}),
           ('m20-mk3', 'Khách Zalo', now(), now(), 'zalo_oa', NULL),
           ('m20-mk4', 'Khách cũ', now() - interval '40 days', now(), 'facebook', {page})"
    ))
    .await;
    let r = ok(&a, p, SALE_A).await;
    assert_eq!(r["period"], "week");
    assert_eq!(n(&r, "posts_scheduled") - n(&before, "posts_scheduled"), 1);
    assert_eq!(n(&r, "broadcasts_running") - n(&before, "broadcasts_running"), 1);
    assert_eq!(n(&r, "new_contacts") - n(&before, "new_contacts"), 3);
    assert_eq!(
        n(&r, "new_contacts_from_pages") - n(&before, "new_contacts_from_pages"),
        2
    );
    assert_eq!(
        r["automations"]["chat_link_clicks"].as_i64().unwrap()
            - before["automations"]["chat_link_clicks"].as_i64().unwrap(),
        7
    );
    let row = r["by_source"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["page_id"] == json!(page))
        .cloned()
        .unwrap();
    assert_eq!(
        row,
        json!({ "channel": "facebook", "page_id": page, "name": "Trang m20", "count": 2 })
    );
    // Page vừa nối chưa có luật bình luận nào.
    assert!(n(&r, "pages_without_rules") >= 1);
    let m = ok(&a, &format!("{p}?period=month"), ADMIN).await;
    assert_eq!(m["period"], "month");
    teardown().await;
}
