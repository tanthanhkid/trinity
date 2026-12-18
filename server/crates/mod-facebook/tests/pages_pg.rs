//! Kết nối Fanpage trên Postgres thật (`public` đã migrate bằng Prisma) với máy chủ giả Graph (wiremock; kịch bản như C06b).
//!
//! Chạy: `TEST_DATABASE_URL=postgresql://$USER@localhost:5432/trinity_<tên> cargo test -p mod-facebook --test pages_pg -- --ignored`
//! Dữ liệu mang tiền tố `m46`, tự dọn. Pool chỉ 1 kết nối: nếu mã giữ kết nối khi gọi Graph (HTTP) hoặc xin kết nối thứ hai trong
//! lúc đang giữ một, test sẽ treo rồi hết hạn chờ.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use mod_facebook::config::Env;
use mod_facebook::graph::GraphClient;
use mod_facebook::pages::{self, Ctx, UpdatePage};
use mod_facebook::state::{sign_state, verify_state};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection};
use trinity_db::platform::Platform;
use trinity_db::{CompanyRef, Db, DbConfig};
use trinity_integrations::webhooks::secret::{decrypt_secret, load_secret_key};
use wiremock::matchers::{header, method, path, path_regex, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// (page_id, tên, đã đăng ký webhook, trạng thái token, người nhận mặc định, nguồn khách, người nối, đang bật).
type PageRow = (String, String, bool, String, i32, i32, i32, bool);

const NOW: i64 = 1_800_000_000_000;

fn serial() -> &'static tokio::sync::Mutex<()> {
    static S: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    S.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn env_for(graph_base: &str) -> Env {
    let base = graph_base.to_owned();
    let key = STANDARD.encode([7_u8; 32]);
    Arc::new(move |k| match k {
        "JWT_SECRET" => Some("bi-mat-jwt".into()),
        "INTEGRATIONS_SECRET_KEY" => Some(key.clone()),
        "INTEGRATIONS_PUBLIC_BASE_URL" => Some("https://crm.example.test".into()),
        "FACEBOOK_APP_ID" => Some("123".into()),
        "FACEBOOK_APP_SECRET" => Some("shh".into()),
        "FACEBOOK_GRAPH_BASE_URL" => Some(base.clone()),
        _ => None,
    })
}

fn status(e: trinity_kernel::error::AppError) -> (u16, String) {
    let (s, b) = e.response(true);
    (s, serde_json::to_string(&b.message).unwrap())
}

fn json_of(v: &impl serde::Serialize) -> Value {
    serde_json::from_str(&serde_json::to_string(v).unwrap()).unwrap()
}

async fn exec(c: &mut PgConnection, sql: &str) {
    sqlx::query(sqlx::AssertSqlSafe(sql.to_owned()))
        .execute(&mut *c)
        .await
        .unwrap();
}

async fn clean(c: &mut PgConnection) {
    exec(c, "DELETE FROM facebook_pages").await;
    exec(c, "DELETE FROM social_accounts WHERE external_id LIKE 'm46%'").await;
    exec(
        c,
        "DELETE FROM setting_options WHERE value LIKE 'm46%' OR value LIKE 'facebook%' OR value ~ '^m[0-9]+[a-z]*_fb$'",
    )
    .await;
    exec(
        c,
        "DELETE FROM notification_logs WHERE recipient_id IN (SELECT id FROM users WHERE email LIKE 'm46%@test.local')",
    )
    .await;
    exec(c, "DELETE FROM users WHERE email LIKE 'm46%@test.local'").await;
}

async fn one_i32(c: &mut PgConnection, sql: &str) -> i32 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut *c)
        .await
        .unwrap()
}

fn graph_error(code: i64) -> Value {
    json!({ "error": { "message": format!("Lỗi Graph giả {code}"), "type": "OAuthException", "code": code, "fbtrace_id": "MOCKTRACE" } })
}

async fn mount_login(server: &MockServer) {
    let ok = |b: Value| ResponseTemplate::new(200).set_body_json(b);
    Mock::given(method("GET"))
        .and(path("/v25.0/oauth/access_token"))
        .and(query_param("code", "CODE"))
        .respond_with(ok(json!({ "access_token": "SHORT" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/oauth/access_token"))
        .and(query_param("grant_type", "fb_exchange_token"))
        .respond_with(ok(json!({ "access_token": "LONG" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/me/accounts"))
        .and(header("authorization", "Bearer LONG"))
        .respond_with(ok(json!({ "data": [
            { "id": "m46a", "name": "Quán A", "access_token": "PTa", "tasks": ["MANAGE"], "picture": { "data": { "url": "https://img/a.png" } } },
            { "id": "m46b", "name": "Quán B", "access_token": "PTb" },
            { "id": "m46c", "name": "Quán C", "access_token": "PTc", "tasks": ["MESSAGING"] },
            { "id": "m46d", "name": "Quán D không có token" },
            "phần tử hỏng"
        ] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/me/permissions"))
        .respond_with(ok(json!({ "data": [
            { "permission": "pages_show_list", "status": "granted" }, { "permission": "pages_read_engagement", "status": "granted" },
            { "permission": "pages_manage_posts", "status": "granted" }
        ] })))
        .mount(server)
        .await;
    // Page B không đăng ký được webhook (thiếu quyền): vẫn được nối, `subscribed = false`.
    Mock::given(method("POST"))
        .and(path("/v25.0/m46b/subscribed_apps"))
        .respond_with(ResponseTemplate::new(400).set_body_json(graph_error(10)))
        .with_priority(1)
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path_regex(r"^/v25\.0/m46./subscribed_apps$"))
        .respond_with(ok(json!({ "success": true })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/me/messenger_profile"))
        .respond_with(ok(json!({ "data": [] })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v25.0/me/messenger_profile"))
        .respond_with(ok(json!({ "result": "success" })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/debug_token"))
        .respond_with(ok(json!({ "data": { "is_valid": true, "expires_at": 0 } })))
        .mount(server)
        .await;
}

#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn ket_noi_fanpage_day_du() {
    let _g = serial().lock().await;
    let _ = rustls::crypto::ring::default_provider().install_default();
    let url = std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL");
    let mut cfg = DbConfig::new(url);
    cfg.pool_size = 1;
    cfg.acquire_timeout = Duration::from_secs(3);
    let db = Db::connect(&cfg).await.expect("nối DB");
    let platform = Platform::new(&db);
    let company = CompanyRef::DEFAULT;
    let server = MockServer::start().await;
    let env = env_for(&server.uri());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    let graph = GraphClient::new(env.clone(), Arc::new(move |o| s2.lock().unwrap().push(o)));
    let ctx = Ctx {
        db: &db,
        env: &env,
        graph: &graph,
        platform: &platform,
        company,
    };
    let key = load_secret_key(&|k: &str| env(k)).unwrap();

    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let mk_user = |tag: &'static str, active: bool| {
        format!(
            "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m46{tag}@test.local', 'x', 'M46', '{}', now()) RETURNING id",
            if active { "active" } else { "inactive" }
        )
    };
    let actor = one_i32(&mut c, &mk_user("a", true)).await;
    let other = one_i32(&mut c, &mk_user("b", true)).await;
    let gone = one_i32(&mut c, &mk_user("c", false)).await;
    // Từ migration 0036, "còn hoạt động" là tư cách thành viên (`org_members.status`, view `org_users`), không còn là
    // `users.status`: khoá người này trong tổ chức.
    sqlx::query("UPDATE org_members SET status = 'locked' WHERE user_id = $1")
        .bind(gone)
        .execute(&mut *c)
        .await
        .unwrap();
    let src_fb = one_i32(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm46_fb', 'Facebook Ads', now()) RETURNING id").await;
    let src_other = one_i32(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm46_x', 'Giới thiệu', now()) RETURNING id").await;
    let stage = one_i32(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_stage', 'm46_s', 'Giai đoạn', now()) RETURNING id").await;
    drop(c); // pool chỉ 1 kết nối: trả lại trước khi gọi hàm của mô-đun

    // Trạng thái cấu hình và URL đăng nhập: `state` ký cho đúng người bấm, đủ quyền Messenger + đăng bài, không lộ secret.
    let st = json_of(&pages::status(&env));
    assert_eq!(
        (
            st["configured"].as_bool(),
            st["secret_key_configured"].as_bool(),
            st["verify_token_set"].as_bool()
        ),
        (Some(true), Some(true), Some(false))
    );
    assert_eq!(
        st["oauth_redirect_uri"],
        "https://crm.example.test/api/v1/facebook/oauth/callback"
    );
    assert!(!st.to_string().contains("shh"));
    let u = pages::connect_url(&ctx, actor, NOW).await.unwrap();
    let url = u["url"].as_str().unwrap();
    assert!(url.starts_with("https://www.facebook.com/v25.0/dialog/oauth?client_id=123&redirect_uri=https%3A%2F%2Fcrm.example.test%2Fapi%2Fv1%2Ffacebook%2Foauth%2Fcallback&state="), "{url}");
    assert!(
        url.contains("pages_messaging%2Cpages_manage_metadata")
            && url.contains("pages_manage_posts")
            && url.ends_with("&response_type=code")
    );
    let state = url::Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == "state")
        .unwrap()
        .1
        .into_owned();
    assert_eq!(verify_state("bi-mat-jwt", &state, NOW, false, None), Some(actor));
    // Chưa cấu hình ⇒ 503 với câu của bản Node.
    let bare: Env = Arc::new(|_| None);
    let bare_graph = GraphClient::new(bare.clone(), Arc::new(|_| {}));
    let bare_ctx = Ctx {
        db: &db,
        env: &bare,
        graph: &bare_graph,
        platform: &platform,
        company,
    };
    let (code, msg) = status(pages::connect_url(&bare_ctx, actor, NOW).await.unwrap_err());
    assert_eq!(code, 503);
    assert!(msg.contains("FACEBOOK_APP_ID"), "{msg}");

    // State sai/hết hạn/của người khác ⇒ 400, chưa gọi Facebook.
    mount_login(&server).await;
    let bad = pages::handle_callback(&ctx, "CODE", "khong.hop.le", NOW)
        .await
        .unwrap_err();
    assert_eq!(status(bad).0, 400);
    let expired = sign_state("bi-mat-jwt", actor, None, NOW - 11 * 60 * 1000);
    assert_eq!(
        status(pages::handle_callback(&ctx, "CODE", &expired, NOW).await.unwrap_err()).0,
        400
    );
    assert!(server.received_requests().await.unwrap().is_empty());

    // Callback: 3 Page. A (MANAGE) và B (không có task) có phần đăng bài, C (chỉ MESSAGING) thì không.
    let r = pages::handle_callback(&ctx, "CODE", &state, NOW).await.unwrap();
    assert_eq!(
        (r.connected, r.failed, r.posting),
        (3, 2, 2),
        "Page thiếu access_token và phần tử hỏng chỉ tính là Page lỗi"
    );
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    let rows: Vec<PageRow> = sqlx::query_as(
        "SELECT page_id, name, subscribed, token_status, default_assignee_id, contact_source_id, connected_by, is_active FROM facebook_pages WHERE page_id LIKE 'm46%' ORDER BY page_id",
    )
    .fetch_all(&mut *c)
    .await
    .unwrap();
    assert_eq!(
        rows[0],
        (
            "m46a".into(),
            "Quán A".into(),
            true,
            "active".into(),
            actor,
            src_fb,
            actor,
            true
        )
    );
    assert_eq!(
        (rows[1].0.as_str(), rows[1].2),
        ("m46b", false),
        "đăng ký webhook lỗi vẫn nối Page"
    );
    assert_eq!((rows[2].0.as_str(), rows[2].3.as_str()), ("m46c", "active"));
    // Token lưu mã hoá và giải mã được; không bao giờ ở dạng rõ.
    let enc: String = sqlx::query_scalar("SELECT token_enc FROM facebook_pages WHERE page_id = 'm46a'")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(enc.starts_with("v1.") && !enc.contains("PTa"));
    assert_eq!(decrypt_secret(&enc, &key).unwrap(), "PTa");
    let soc: Vec<(String, String, String, Option<String>)> =
        sqlx::query_as("SELECT external_id, scopes, status, avatar_url FROM social_accounts WHERE external_id LIKE 'm46%' ORDER BY external_id").fetch_all(&mut *c).await.unwrap();
    assert_eq!(soc.len(), 2);
    assert_eq!(
        (
            soc[0].0.as_str(),
            soc[0].1.as_str(),
            soc[0].2.as_str(),
            soc[0].3.as_deref()
        ),
        (
            "m46a",
            "pages_show_list pages_read_engagement pages_manage_posts",
            "active",
            Some("https://img/a.png")
        )
    );
    // Mỗi lời gọi Graph đã báo cho cửa sổ lỗi; có lỗi 10 (đọc/đăng ký, không phải gửi) nhưng không có lời gọi GỬI nào.
    assert!(seen.lock().unwrap().iter().any(|o| o.code == Some(10)) && seen.lock().unwrap().iter().all(|o| !o.send));

    // Danh sách: không lộ token, thứ tự khoá như bản Node, trạng thái đăng bài.
    let list = pages::list(&mut c).await.unwrap();
    let v = json_of(&list[0]);
    let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    assert_eq!(&keys[..4], ["id", "page_id", "name", "token_status"]);
    assert_eq!(&keys[keys.len() - 2..], ["posting", "disconnected"]);
    assert!(!v.to_string().contains("token_enc") && !v.to_string().contains("PTa"));
    assert_eq!(
        (v["posting"].as_str(), v["disconnected"].as_bool()),
        (Some("on"), Some(false))
    );
    assert_eq!(json_of(&list[2])["posting"], Value::Null);
    let id_a = list.iter().find(|p| p.page_id == "m46a").unwrap().id;
    let id_b = list.iter().find(|p| p.page_id == "m46b").unwrap().id;
    let id_c = list.iter().find(|p| p.page_id == "m46c").unwrap().id;

    // Cập nhật: người nhận phải đang hoạt động; nguồn phải là contact_source đang bật.
    let up = |a: Option<i32>, s: Option<i32>, act: Option<bool>| UpdatePage {
        default_assignee_id: a,
        contact_source_id: s,
        is_active: act,
    };
    assert_eq!(
        status(
            pages::update(&mut c, id_a, &up(Some(gone), None, None), actor)
                .await
                .unwrap_err()
        )
        .0,
        400
    );
    let v = json_of(
        &pages::update(&mut c, id_a, &up(Some(other), Some(src_other), None), actor)
            .await
            .unwrap(),
    );
    assert_eq!(
        (v["default_assignee_id"].as_i64(), v["contact_source_id"].as_i64()),
        (Some(i64::from(other)), Some(i64::from(src_other)))
    );
    assert!(
        pages::update(&mut c, id_a, &up(Some(actor), None, None), actor)
            .await
            .is_ok(),
        "tự gán cho mình thì không cần phạm vi"
    );
    assert_eq!(
        status(
            pages::update(&mut c, id_a, &up(None, Some(stage), None), actor)
                .await
                .unwrap_err()
        )
        .0,
        400
    );
    assert_eq!(
        status(
            pages::update(&mut c, id_a, &up(None, Some(2_000_000_000), None), actor)
                .await
                .unwrap_err()
        )
        .0,
        400
    );
    assert_eq!(
        status(
            pages::update(&mut c, 2_000_000_000, &up(None, None, Some(false)), actor)
                .await
                .unwrap_err()
        )
        .0,
        404
    );
    assert!(
        !pages::update(&mut c, id_a, &up(None, None, Some(false)), actor)
            .await
            .unwrap()
            .is_active
    );
    drop(c);

    // Kiểm token: còn sống ⇒ active (+ đăng ký lại webhook); 190 ⇒ invalid; lỗi Graph khác ⇒ 503 và giữ trạng thái.
    Mock::given(method("GET"))
        .and(path("/v25.0/debug_token"))
        .and(query_param("input_token", "PTc"))
        .respond_with(ResponseTemplate::new(400).set_body_json(graph_error(190)))
        .with_priority(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v25.0/debug_token"))
        .and(query_param("input_token", "PTb"))
        .respond_with(ResponseTemplate::new(500).set_body_json(graph_error(2)))
        .with_priority(1)
        .mount(&server)
        .await;
    let ok = json_of(&pages::check_token(&ctx, id_a, NOW).await.unwrap());
    assert_eq!(
        (ok["token_status"].as_str(), ok["subscribed"].as_bool()),
        (Some("active"), Some(true))
    );
    let inv = json_of(&pages::check_token(&ctx, id_c, NOW).await.unwrap());
    assert_eq!(inv["token_status"], "invalid");
    assert_eq!(
        status(pages::check_token(&ctx, id_b, NOW).await.unwrap_err()),
        (
            503,
            "\"Không kiểm tra được token với Facebook, thử lại sau.\"".to_owned()
        )
    );
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    let b_status: String = sqlx::query_scalar("SELECT token_status FROM facebook_pages WHERE page_id = 'm46b'")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(b_status, "active", "lỗi Graph tạm thời không đổi trạng thái token");
    // Page nội bộ: Page tắt ⇒ không có token; Page bật ⇒ token giải mã; đánh dấu token hỏng.
    assert!(
        pages::active_page_with_token(&mut c, &env, "m46a")
            .await
            .unwrap()
            .is_none(),
        "Page đã tắt"
    );
    let (p, tok) = pages::active_page_with_token(&mut c, &env, "m46c")
        .await
        .unwrap()
        .unwrap();
    assert_eq!((p.page_id.as_str(), tok.as_str()), ("m46c", "PTc"));
    pages::mark_token_invalid(&mut c, "m46b").await.unwrap();
    let b_status: String = sqlx::query_scalar("SELECT token_status FROM facebook_pages WHERE page_id = 'm46b'")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(b_status, "invalid");
    drop(c);

    // Ngắt kết nối: huỷ đăng ký webhook, xoá token, tắt; ngắt lần nữa không gọi Graph; không bật lại khi chưa nối lại.
    Mock::given(method("POST"))
        .and(path("/v25.0/m46c/subscribed_apps"))
        .and(query_param("subscribed_fields", ""))
        .and(header("authorization", "Bearer PTc"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "success": true })))
        .with_priority(1)
        .expect(1)
        .mount(&server)
        .await;
    pages::disconnect(&ctx, id_c).await.unwrap();
    let before = server.received_requests().await.unwrap().len();
    pages::disconnect(&ctx, id_c).await.unwrap();
    assert_eq!(
        server.received_requests().await.unwrap().len(),
        before,
        "Page đã ngắt không còn token để gọi Graph"
    );
    assert_eq!(status(pages::disconnect(&ctx, 2_000_000_000).await.unwrap_err()).0, 404);
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    let row: (bool, String, bool) =
        sqlx::query_as("SELECT is_active, token_enc, subscribed FROM facebook_pages WHERE page_id = 'm46c'")
            .fetch_one(&mut *c)
            .await
            .unwrap();
    assert_eq!(row, (false, String::new(), false));
    let dv = json_of(
        pages::list(&mut c)
            .await
            .unwrap()
            .iter()
            .find(|p| p.page_id == "m46c")
            .unwrap(),
    );
    assert_eq!(dv["disconnected"], true);
    assert_eq!(
        status(
            pages::update(&mut c, id_c, &up(None, None, Some(true)), actor)
                .await
                .unwrap_err()
        )
        .0,
        400,
        "phải nối lại mới bật được"
    );
    drop(c); // pool chỉ 1 kết nối
    assert_eq!(status(pages::check_token(&ctx, id_c, NOW).await.unwrap_err()).0, 400);
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    // Phần đăng bài người dùng đã gỡ (`disabled`) giữ nguyên khi nối lại; Page đã tắt không tự bật lại.
    exec(
        &mut c,
        "UPDATE social_accounts SET status = 'disabled' WHERE external_id = 'm46a'",
    )
    .await;
    drop(c);
    let again = pages::handle_callback(&ctx, "CODE", &state, NOW).await.unwrap();
    assert_eq!(
        (again.connected, again.failed, again.posting),
        (3, 2, 1),
        "m46a bị gỡ đăng bài nên không tính"
    );
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    let a: (bool, String) = sqlx::query_as("SELECT is_active, token_status FROM facebook_pages WHERE page_id = 'm46a'")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        a,
        (false, "active".to_owned()),
        "Page người dùng đã tắt không tự bật lại"
    );
    let c_row: (bool, bool) =
        sqlx::query_as("SELECT is_active, token_enc <> '' FROM facebook_pages WHERE page_id = 'm46c'")
            .fetch_one(&mut *c)
            .await
            .unwrap();
    // Page đã GỠ (hết token) mà người dùng chọn lại ở hộp thoại nối thì tự bật lại (#624, upsert trong `handle_callback`).
    assert_eq!(
        c_row,
        (true, true),
        "Page đã gỡ được chọn lại ⇒ có token mới và bật lại"
    );
    let sa: String = sqlx::query_scalar("SELECT status FROM social_accounts WHERE external_id = 'm46a'")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(sa, "disabled");
    let lv = pages::list(&mut c).await.unwrap();
    assert_eq!(
        json_of(lv.iter().find(|p| p.page_id == "m46a").unwrap())["posting"],
        "removed"
    );
    // Token đã lưu không giải mã được (khoá đổi, dữ liệu hỏng) ⇒ 503 như lỗi Graph tạm thời, không 500.
    exec(
        &mut c,
        "UPDATE facebook_pages SET token_enc = 'v1.hong.hong.hong' WHERE page_id = 'm46b'",
    )
    .await;
    drop(c);
    assert_eq!(
        status(pages::check_token(&ctx, id_b, NOW).await.unwrap_err()),
        (
            503,
            "\"Không kiểm tra được token với Facebook, thử lại sau.\"".to_owned()
        )
    );
    let mut c = db.tenant(company).await.unwrap().acquire().await.unwrap();
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM facebook_pages WHERE page_id = 'm46d'")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(rows, 0, "Page thiếu token không được lưu");
    clean(&mut c).await;
}

const OTHER: &str = "m46 Công ty kia";
const THIRD: &str = "m46 Công ty ba";

async fn cleanup_orgs(o: &mut PgConnection) {
    exec(
        o,
        "DELETE FROM org_routes WHERE kind = 'facebook_post' AND external_id LIKE 'm46%'",
    )
    .await;
    for name in [OTHER, THIRD] {
        let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM orgs WHERE name = $1")
            .bind(name)
            .fetch_all(&mut *o)
            .await
            .unwrap();
        for id in ids {
            for t in [
                "facebook_broadcast_recipients",
                "facebook_broadcasts",
                "facebook_conversations",
                "social_post_targets",
                "social_posts",
                "social_accounts",
                "facebook_pages",
                "audit_logs",
                "notification_logs",
                "setting_options",
                "org_members",
            ] {
                exec(o, &format!("DELETE FROM {t} WHERE org_id = {id}")).await;
            }
            exec(o, &format!("DELETE FROM orgs WHERE id = {id}")).await;
        }
        exec(o, "DELETE FROM notification_logs WHERE recipient_id IN (SELECT id FROM users WHERE email LIKE 'm46own%@test.local')").await;
        exec(
            o,
            "DELETE FROM org_members WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'm46own%@test.local')",
        )
        .await;
        exec(o, "DELETE FROM users WHERE email LIKE 'm46own%@test.local'").await;
    }
}

/// Công ty `name` đang giữ Page `m46a` kèm dữ liệu cũ; trả (id công ty, id quản trị của công ty đó).
async fn org_holding_m46a(o: &mut PgConnection, name: &str) -> (i32, i32) {
    let org = one_i32(
        o,
        &format!("INSERT INTO orgs (name) VALUES ('{name}') RETURNING id::int"),
    )
    .await;
    let admin = one_i32(
        o,
        &format!("INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m46own{org}@test.local', 'x', 'Chu', 'active', now()) RETURNING id"),
    )
    .await;
    exec(
        o,
        &format!(
            "INSERT INTO org_members (org_id, user_id, role) VALUES ({org}, {admin}, 'owner') ON CONFLICT DO NOTHING"
        ),
    )
    .await;
    exec(o, &format!("INSERT INTO setting_options (org_id, group_key, value, label, updated_at) VALUES ({org}, 'contact_source', 'm46_fb', 'Facebook', now())")).await;
    exec(o, &format!("INSERT INTO facebook_pages (org_id, page_id, name, token_enc, subscribed, is_active, default_assignee_id, contact_source_id, connected_by) VALUES ({org}, 'm46a', 'Quán A cũ', 'tok', true, true, {admin}, 1, {admin})")).await;
    exec(o, &format!("INSERT INTO social_accounts (org_id, network, external_id, name, access_token_enc, connected_by, status) VALUES ({org}, 'facebook', 'm46a', 'Quán A cũ', 'tok', {admin}, 'active')")).await;
    exec(o, &format!("INSERT INTO social_posts (org_id, content, scheduled_at, created_by) VALUES ({org}, 'hẹn giờ', now() + interval '1 day', {admin})")).await;
    exec(o, &format!("INSERT INTO social_post_targets (org_id, post_id, account_id, network, status) SELECT {org}, p.id, a.id, 'facebook', 'queued' FROM social_posts p, social_accounts a WHERE p.org_id = {org} AND a.org_id = {org}")).await;
    exec(o, &format!("INSERT INTO facebook_conversations (org_id, page_id, psid, customer_name) VALUES ({org}, 'm46a', 'psid1', 'Khách cũ')")).await;
    exec(o, &format!("INSERT INTO facebook_broadcasts (org_id, name, page_id, text, status, scheduled_at, created_by) VALUES ({org}, 'lô', 'm46a', 'xin chào', 'scheduled', now() + interval '1 day', {admin})")).await;
    exec(o, &format!("INSERT INTO org_routes (kind, external_id, org_id) VALUES ('facebook_page', 'm46a', {org}) ON CONFLICT DO NOTHING")).await;
    (org, admin)
}

struct Env1 {
    db: Db,
    platform: Platform,
    env: Env,
    graph: GraphClient,
    _server: MockServer,
    url: String,
}

async fn env1(pool: u32) -> Env1 {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let url = std::env::var("TEST_DATABASE_URL").expect("test pg cần TEST_DATABASE_URL");
    let mut cfg = DbConfig::new(url.clone());
    cfg.pool_size = pool;
    cfg.acquire_timeout = Duration::from_secs(5);
    let db = Db::connect(&cfg).await.expect("nối DB");
    let platform = Platform::new(&db);
    let server = MockServer::start().await;
    mount_login(&server).await;
    let env = env_for(&server.uri());
    let graph = GraphClient::new(env.clone(), Arc::new(|_| {}));
    Env1 {
        db,
        platform,
        env,
        graph,
        _server: server,
        url,
    }
}

async fn route_org(o: &mut PgConnection, page: &str) -> Option<i32> {
    sqlx::query_scalar::<_, i64>("SELECT org_id FROM org_routes WHERE kind = 'facebook_page' AND external_id = $1")
        .bind(page)
        .fetch_optional(&mut *o)
        .await
        .unwrap()
        .map(|v| i32::try_from(v).unwrap())
}

/// Người kết nối sau thắng: Page `m46a` đang ở công ty kia ⇒ chuyển sang công ty này; bên cũ mất Page, giữ dữ liệu, được báo.
#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn ket_noi_fanpage_chuyen_page_tu_cong_ty_khac() {
    let _g = serial().lock().await;
    let e = env1(1).await;
    let company = CompanyRef::DEFAULT;
    let ctx = Ctx {
        db: &e.db,
        env: &e.env,
        graph: &e.graph,
        platform: &e.platform,
        company,
    };
    let mut c = e.db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let actor = one_i32(&mut c, "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m46t@test.local', 'x', 'M46', 'active', now()) RETURNING id").await;
    exec(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm46_fb', 'Facebook Ads', now())").await;
    drop(c);
    let mut o = PgConnection::connect(&e.url).await.unwrap();
    cleanup_orgs(&mut o).await;
    let (other, owner) = org_holding_m46a(&mut o, OTHER).await;
    let state = sign_state("bi-mat-jwt", actor, None, NOW);

    let r = pages::handle_callback(&ctx, "CODE", &state, NOW).await.unwrap();
    assert_eq!(r.connected, 3, "cả A, B, C đều nối: {r:?}");
    assert!(r.taken.is_empty(), "{r:?}");
    assert_eq!(r.moved.len(), 1, "{r:?}");
    assert!(
        r.moved[0].contains("«Quán A»") && r.moved[0].contains("chuyển từ công ty khác"),
        "{:?}",
        r.moved
    );
    assert!(
        !r.moved[0].contains("Công ty kia"),
        "không lộ tên công ty cũ: {:?}",
        r.moved
    );

    // Webhook định tuyến về công ty mới.
    assert_eq!(route_org(&mut o, "m46a").await, Some(1));
    assert_eq!(
        e.platform
            .company_for_route(trinity_db::platform::RouteKind::FacebookPage, "m46a")
            .await
            .unwrap(),
        Some(1)
    );
    // Công ty mới có Page, token mới, đang bật.
    let (active, tok): (bool, String) =
        sqlx::query_as("SELECT is_active, token_enc FROM facebook_pages WHERE org_id = 1 AND page_id = 'm46a'")
            .fetch_one(&mut o)
            .await
            .unwrap();
    assert!(active && !tok.is_empty());
    // Công ty cũ: Page tắt + hết token, kênh đăng bài tắt, lịch hẹn giờ và lượt gửi hàng loạt dừng.
    let (active, tok, sub): (bool, String, bool) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT is_active, token_enc, subscribed FROM facebook_pages WHERE org_id = {other} AND page_id = 'm46a'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert!(!active && tok.is_empty() && !sub);
    let (st, atok): (String, String) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT status, access_token_enc FROM social_accounts WHERE org_id = {other} AND external_id = 'm46a'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert_eq!((st.as_str(), atok.as_str()), ("disabled", ""));
    let ts: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT status FROM social_post_targets WHERE org_id = {other}"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert_eq!(ts, "cancelled");
    let bs: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT status FROM facebook_broadcasts WHERE org_id = {other}"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert_eq!(bs, "cancelled");
    // Dữ liệu cũ giữ ở công ty cũ.
    let convs: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT count(*) FROM facebook_conversations WHERE org_id = {other} AND page_id = 'm46a'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert_eq!(convs, 1);
    let moved_convs: i64 =
        sqlx::query_scalar("SELECT count(*) FROM facebook_conversations WHERE org_id = 1 AND page_id = 'm46a'")
            .fetch_one(&mut o)
            .await
            .unwrap();
    assert_eq!(moved_convs, 0, "dữ liệu cũ không chuyển");
    // Audit + thông báo ở công ty cũ (không lộ tên công ty mới, người nối không phải quản trị ở đó).
    let (aud_user, meta): (Option<i32>, String) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT user_id, metadata::text FROM audit_logs WHERE org_id = {other} AND action = 'transfer_out'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert_eq!(aud_user, None);
    assert!(meta.contains("m46a"), "{meta}");
    let body: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT body FROM notification_logs WHERE org_id = {other} AND recipient_id = {owner} AND event_type = 'facebook.page.transferred_out'")))
        .fetch_one(&mut o).await.unwrap();
    assert!(
        body.contains("«Quán A»") && body.contains("một công ty khác") && body.contains("đã gỡ Page khỏi công ty này"),
        "{body}"
    );
    // Bên mới: audit + thông báo cho người nối.
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_logs WHERE org_id = 1 AND action = 'transfer_in'")
        .fetch_one(&mut o)
        .await
        .unwrap();
    assert_eq!(n, 1);
    let nb: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT body FROM notification_logs WHERE org_id = 1 AND recipient_id = {actor} AND event_type = 'facebook.page.transferred_in'"))).fetch_one(&mut o).await.unwrap();
    assert!(nb.contains("chuyển từ công ty khác"), "{nb}");

    // Nối lại cùng công ty: không đổi gì, không thêm thông báo.
    let r = pages::handle_callback(&ctx, "CODE", &state, NOW).await.unwrap();
    assert_eq!(r.connected, 3);
    assert!(r.moved.is_empty(), "{r:?}");
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_logs WHERE action = 'transfer_in' AND org_id = 1")
        .fetch_one(&mut o)
        .await
        .unwrap();
    assert_eq!(n, 1);

    // Vòng về: công ty cũ nối lại thì lấy lại Page, cả hộp thư lẫn kênh đăng bài (kênh bị lấy đi không bị coi là «người dùng tự gỡ»).
    let last: Option<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT last_error FROM social_accounts WHERE org_id = {other} AND external_id = 'm46a'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert_eq!(last.as_deref(), Some("transferred_out"));
    let c_other = CompanyRef::new(i64::from(other)).unwrap();
    let ctx_o = Ctx {
        db: &e.db,
        env: &e.env,
        graph: &e.graph,
        platform: &e.platform,
        company: c_other,
    };
    let state_o = sign_state("bi-mat-jwt", actor, Some(other), NOW);
    let r = pages::handle_callback(&ctx_o, "CODE", &state_o, NOW).await.unwrap();
    assert!(r.moved.iter().any(|m| m.contains("«Quán A»")), "{r:?}");
    assert_eq!(route_org(&mut o, "m46a").await, Some(other));
    let (st, tok): (String, String) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT status, access_token_enc FROM social_accounts WHERE org_id = {other} AND external_id = 'm46a'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert!(st == "active" && !tok.is_empty(), "{st}");
    let live: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT is_active AND token_enc <> '' FROM facebook_pages WHERE org_id = {other} AND page_id = 'm46a'"
    )))
    .fetch_one(&mut o)
    .await
    .unwrap();
    assert!(live);

    cleanup_orgs(&mut o).await;
    let mut c = e.db.tenant(company).await.unwrap().acquire().await.unwrap();
    exec(
        &mut c,
        "DELETE FROM audit_logs WHERE action IN ('transfer_in', 'transfer_out')",
    )
    .await;
    clean(&mut c).await;
}

/// Người nối cũng là quản trị ở công ty cũ ⇒ hai bên thấy tên công ty còn lại.
#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn ket_noi_fanpage_chuyen_page_nguoi_noi_la_quan_tri_cong_ty_cu() {
    let _g = serial().lock().await;
    let e = env1(1).await;
    let company = CompanyRef::DEFAULT;
    let ctx = Ctx {
        db: &e.db,
        env: &e.env,
        graph: &e.graph,
        platform: &e.platform,
        company,
    };
    let mut c = e.db.tenant(company).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let actor = one_i32(&mut c, "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m46t@test.local', 'x', 'M46', 'active', now()) RETURNING id").await;
    exec(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm46_fb', 'Facebook Ads', now())").await;
    drop(c);
    let mut o = PgConnection::connect(&e.url).await.unwrap();
    cleanup_orgs(&mut o).await;
    let (other, _) = org_holding_m46a(&mut o, OTHER).await;
    exec(
        &mut o,
        &format!("INSERT INTO org_members (org_id, user_id, role) VALUES ({other}, {actor}, 'admin')"),
    )
    .await;
    let state = sign_state("bi-mat-jwt", actor, None, NOW);
    let r = pages::handle_callback(&ctx, "CODE", &state, NOW).await.unwrap();
    assert!(r.moved[0].contains("«m46 Công ty kia»"), "{:?}", r.moved);
    let body: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT body FROM notification_logs WHERE org_id = {other} AND event_type = 'facebook.page.transferred_out' LIMIT 1"))).fetch_one(&mut o).await.unwrap();
    assert!(body.contains("sang công ty «"), "{body}");
    cleanup_orgs(&mut o).await;
    let mut c = e.db.tenant(company).await.unwrap().acquire().await.unwrap();
    exec(
        &mut c,
        "DELETE FROM audit_logs WHERE action IN ('transfer_in', 'transfer_out')",
    )
    .await;
    clean(&mut c).await;
}

/// Hai công ty cùng nối Page đang ở công ty thứ ba, đồng thời: tuần tự hoá, cuối cùng đúng MỘT công ty giữ Page đang bật.
#[tokio::test]
#[ignore = "cần Postgres: đặt TEST_DATABASE_URL rồi chạy với --ignored"]
async fn ket_noi_fanpage_hai_cong_ty_dong_thoi() {
    let _g = serial().lock().await;
    let e = env1(6).await;
    let mut o = PgConnection::connect(&e.url).await.unwrap();
    let mut c = e.db.tenant(CompanyRef::DEFAULT).await.unwrap().acquire().await.unwrap();
    clean(&mut c).await;
    let actor = one_i32(&mut c, "INSERT INTO users (email, password_hash, full_name, status, updated_at) VALUES ('m46t@test.local', 'x', 'M46', 'active', now()) RETURNING id").await;
    exec(&mut c, "INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'm46_fb', 'Facebook Ads', now())").await;
    drop(c);
    cleanup_orgs(&mut o).await;
    let (other, _) = org_holding_m46a(&mut o, OTHER).await;
    let third = one_i32(
        &mut o,
        &format!("INSERT INTO orgs (name) VALUES ('{THIRD}') RETURNING id::int"),
    )
    .await;
    exec(&mut o, &format!("INSERT INTO setting_options (org_id, group_key, value, label, updated_at) VALUES ({third}, 'contact_source', 'm46_fb', 'Facebook', now())")).await;
    let c1 = CompanyRef::DEFAULT;
    let c3 = CompanyRef::new(i64::from(third)).unwrap();
    let ctx1 = Ctx {
        db: &e.db,
        env: &e.env,
        graph: &e.graph,
        platform: &e.platform,
        company: c1,
    };
    let ctx3 = Ctx {
        db: &e.db,
        env: &e.env,
        graph: &e.graph,
        platform: &e.platform,
        company: c3,
    };
    let (s1, s3) = (
        sign_state("bi-mat-jwt", actor, Some(1), NOW),
        sign_state("bi-mat-jwt", actor, Some(third), NOW),
    );
    let (r1, r3) = tokio::join!(
        pages::handle_callback(&ctx1, "CODE", &s1, NOW),
        pages::handle_callback(&ctx3, "CODE", &s3, NOW)
    );
    r1.unwrap();
    r3.unwrap();
    let owner = route_org(&mut o, "m46a").await.expect("có người giữ Page");
    assert!(owner == 1 || owner == third, "{owner}");
    let active: Vec<(i32, bool)> = sqlx::query_as("SELECT org_id::int, (is_active AND token_enc <> '') FROM facebook_pages WHERE page_id = 'm46a' ORDER BY org_id")
        .fetch_all(&mut o).await.unwrap();
    let live: Vec<i32> = active.iter().filter(|(_, a)| *a).map(|(i, _)| *i).collect();
    assert_eq!(live, vec![owner], "đúng một công ty giữ Page đang bật: {active:?}");
    let _ = other;
    cleanup_orgs(&mut o).await;
    let mut c = e.db.tenant(CompanyRef::DEFAULT).await.unwrap().acquire().await.unwrap();
    exec(
        &mut c,
        "DELETE FROM audit_logs WHERE action IN ('transfer_in', 'transfer_out')",
    )
    .await;
    clean(&mut c).await;
}
