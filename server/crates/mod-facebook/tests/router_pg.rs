//! Router Facebook qua HTTP (K14 thật, quyền thật, Postgres thật): hộp thư, bình luận và luật, link chat, `go/:code` công khai,
//! gửi hàng loạt và `tick`. `public` đã migrate bằng Prisma:
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/trinity_<tên> cargo test -p mod-facebook --test router_pg -- --ignored --test-threads=1`
//! Test tự tạo và xoá user/vai trò 9701..9799 và mọi dòng mang tiền tố `xrf`. Không gọi Graph.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use mod_channel_guard::ChannelGuard;
use mod_facebook::config::Env;
use mod_facebook::routes::{FacebookState, api_router};
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use tower::ServiceExt;
use trinity_auth::jwt::{self, Claims};
use trinity_auth::{Authenticator, Security};
use trinity_db::platform::Platform;
use trinity_db::{CompanyRef, Db, DbConfig};
use trinity_http::router::{AccessDeps, FeatureFuture, OrgFeatureGate};

const JWT: &str = "xrf-jwt-secret-0123456789abcdef0123456789abcdef";
const B: &str = "/api/v1/facebook";
const ADMIN: i32 = 9701; // Quản trị tổ chức
const NOBODY: i32 = 9702;

struct Gate(bool);

impl OrgFeatureGate for Gate {
    fn enabled<'a>(&'a self, _company: CompanyRef, _feature: &'a str) -> FeatureFuture<'a> {
        let on = self.0;
        Box::pin(async move { on })
    }
}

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

async fn app(feature_on: bool) -> Router {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let db = Db::connect(&DbConfig::new(url())).await.unwrap();
    let platform = Platform::new(&db);
    let security = Security::new(db.clone(), platform.clone(), false);
    let env: Env = Arc::new(|k| match k {
        "JWT_SECRET" => Some(JWT.to_owned()),
        _ => None,
    });
    let features: Arc<dyn OrgFeatureGate> = Arc::new(Gate(feature_on));
    let state = Arc::new(FacebookState::new(
        db.clone(),
        platform.clone(),
        env,
        ChannelGuard::new(db, platform),
        features.clone(),
    ));
    let deps = Arc::new(AccessDeps {
        auth: Arc::new(Authenticator::new(security, JWT, &[])),
        features: Some(features),
        guards: Default::default(),
    });
    let (router, table) = api_router(deps).into_parts();
    assert_eq!(table.len(), 38);
    router.with_state(state)
}

/// Router kịch bản (`flows_routes`), cùng state/quyền như [`app`].
async fn app_flows() -> Router {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let db = Db::connect(&DbConfig::new(url())).await.unwrap();
    let platform = Platform::new(&db);
    let security = Security::new(db.clone(), platform.clone(), false);
    let env: Env = Arc::new(|k| match k {
        "JWT_SECRET" => Some(JWT.to_owned()),
        _ => None,
    });
    let features: Arc<dyn OrgFeatureGate> = Arc::new(Gate(true));
    let state = Arc::new(FacebookState::new(
        db.clone(),
        platform.clone(),
        env,
        ChannelGuard::new(db, platform),
        features.clone(),
    ));
    let deps = Arc::new(AccessDeps {
        auth: Arc::new(Authenticator::new(security, JWT, &[])),
        features: Some(features),
        guards: Default::default(),
    });
    let (router, _) = mod_facebook::flows_routes::api_router(deps).into_parts();
    router.with_state(state)
}

fn token(user: i32) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    jwt::sign(
        &Claims::access(i64::from(user), &format!("u{user}@xrf.test"), None, None, now),
        JWT,
    )
    .unwrap()
}

struct Res {
    status: StatusCode,
    body: Value,
    headers: axum::http::HeaderMap,
}

async fn call(app: &Router, method: Method, path: &str, user: Option<i32>, body: Option<Value>) -> Res {
    let mut b = Request::builder().method(method).uri(path);
    if let Some(u) = user {
        b = b.header("authorization", format!("Bearer {}", token(u)));
    }
    let req = match body {
        Some(v) => b
            .header("content-type", "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let (status, headers) = (resp.status(), resp.headers().clone());
    let raw = axum::body::to_bytes(resp.into_body(), 16 << 20).await.unwrap();
    Res {
        status,
        body: serde_json::from_slice(&raw).unwrap_or(Value::Null),
        headers,
    }
}

async fn teardown() {
    exec(
        "DELETE FROM facebook_broadcast_recipients WHERE broadcast_id IN (SELECT id FROM facebook_broadcasts WHERE page_id LIKE 'xrf%');
         DELETE FROM facebook_broadcasts WHERE page_id LIKE 'xrf%';
         DELETE FROM facebook_flow_runs WHERE flow_id IN (SELECT id FROM facebook_flows WHERE page_id LIKE 'xrf%');
         DELETE FROM facebook_flows WHERE page_id LIKE 'xrf%';
         DELETE FROM facebook_chat_links WHERE page_id LIKE 'xrf%';
         DELETE FROM facebook_comment_rules WHERE name LIKE 'xrf%';
         DELETE FROM facebook_messages WHERE conversation_id IN (SELECT id FROM facebook_conversations WHERE page_id LIKE 'xrf%');
         DELETE FROM facebook_conversations WHERE page_id LIKE 'xrf%';
         DELETE FROM audit_logs WHERE resource = 'facebook_pages' AND metadata->>'page_id' LIKE 'xrf%';
         DELETE FROM facebook_pages WHERE page_id LIKE 'xrf%';
         DELETE FROM setting_options WHERE value LIKE 'xrf%';
         DELETE FROM users WHERE id BETWEEN 9701 AND 9799",
    )
    .await;
}

async fn setup() {
    teardown().await;
    for (id, name) in [(ADMIN, "Quản trị kênh"), (NOBODY, "Không quyền")] {
        exec(&format!(
            "INSERT INTO users (id, email, password_hash, full_name, status, updated_at)
             VALUES ({id}, 'u{id}@xrf.test', 'x', '{name}', 'active', now())"
        ))
        .await;
    }
    exec(
        "INSERT INTO org_members (org_id, user_id, role) VALUES (trinity_org_id(), 9701, 'admin'), (trinity_org_id(), 9702, 'member')
         ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role;
         INSERT INTO setting_options (group_key, value, label, updated_at) VALUES ('contact_source', 'xrf_fb', 'Facebook', now());
         INSERT INTO facebook_pages (page_id, name, token_enc, subscribed, token_status, is_active, default_assignee_id, contact_source_id, connected_by, updated_at)
         SELECT 'xrfp', 'Quán XRF', 'x', true, 'active', true, 9701, id, 9701, now() FROM setting_options WHERE value = 'xrf_fb'",
    )
    .await;
}

/// Danh sách kịch bản bọc `{ data: [...] }` như mọi danh sách khác: mảng trần làm màn Kịch bản báo «Không tải được».
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn danh_sach_kich_ban_boc_data() {
    setup().await;
    let a = app_flows().await;
    let r = call(&a, Method::GET, &format!("{B}/flows"), Some(ADMIN), None).await;
    assert_eq!(r.status, 200);
    assert!(r.body["data"].is_array(), "{}", r.body);
    // Lượt chạy của một kịch bản thật cũng bọc `data`.
    let body = json!({ "name": "xrf kịch bản", "page_id": "xrfp", "trigger": "keyword", "keywords": ["chào"],
        "steps": [{ "type": "text", "text": "Xin chào" }], "is_active": false });
    let c = call(&a, Method::POST, &format!("{B}/flows"), Some(ADMIN), Some(body)).await;
    assert_eq!(c.status, 201, "{}", c.body);
    let id = c.body["id"].as_i64().expect("id kịch bản");
    let r = call(&a, Method::GET, &format!("{B}/flows/{id}/runs"), Some(ADMIN), None).await;
    assert_eq!(r.status, 200, "{}", r.body);
    assert!(r.body["data"].is_array(), "{}", r.body);
    let d = call(&a, Method::DELETE, &format!("{B}/flows/{id}"), Some(ADMIN), None).await;
    assert_eq!(d.status, 204, "{}", d.body);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn quyen_va_tinh_nang_to_chuc() {
    setup().await;
    let a = app(true).await;
    for path in ["conversations", "comments", "comment-rules", "chat-links", "broadcasts"] {
        let u = format!("{B}/{path}");
        assert_eq!(call(&a, Method::GET, &u, None, None).await.status, 401, "{path}");
        // Thành viên thường dùng được hộp thư, bình luận, luật, link chat, gửi hàng loạt.
        assert_eq!(
            call(&a, Method::GET, &u, Some(NOBODY), None).await.status,
            200,
            "{path}"
        );
        assert_eq!(call(&a, Method::GET, &u, Some(ADMIN), None).await.status, 200, "{path}");
    }
    // Lead bị giữ vì đủ trần gói có tên/SĐT/email: chỉ quản trị công ty xem, thành viên thường 403.
    let lr = format!("{B}/lead-receipts");
    assert_eq!(call(&a, Method::GET, &lr, Some(NOBODY), None).await.status, 403);
    assert_eq!(call(&a, Method::GET, &lr, Some(ADMIN), None).await.status, 200);
    let off = app(false).await;
    assert_eq!(
        call(&off, Method::GET, &format!("{B}/broadcasts"), Some(ADMIN), None)
            .await
            .status,
        403
    );
    // Hội thoại không có ⇒ 404; id ngoài int4 bị ParseIntPipe chặn 400.
    let r = call(
        &a,
        Method::GET,
        &format!("{B}/conversations/2147483647/messages"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(r.status.as_u16(), 404);
    let r = call(&a, Method::GET, &format!("{B}/broadcasts/abc"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 400);
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn huong_dan_quan_tri_page_chi_soan_khong_gui() {
    setup().await;
    let a = app(true).await;
    let id: i32 = {
        let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
        sqlx::query_scalar("SELECT id FROM facebook_pages WHERE page_id = 'xrfp'")
            .fetch_one(&mut c)
            .await
            .unwrap()
    };
    let path = format!("{B}/pages/{id}/admin-guide");
    // Đăng nhập + Quản trị (thành viên thường ⇒ 403).
    assert_eq!(call(&a, Method::POST, &path, None, Some(json!({}))).await.status, 401);
    assert_eq!(
        call(&a, Method::POST, &path, Some(NOBODY), Some(json!({})))
            .await
            .status,
        403
    );
    // Soạn: tên Page thật, lời chào theo người nhận, không gửi gì.
    let r = call(
        &a,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({ "recipient": " Chị Lan ", "note": "Cảm ơn chị." })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 200, "{}", r.body);
    assert_eq!(r.body["sent"], json!(false));
    assert_eq!(r.body["page_id"], json!("xrfp"));
    assert_eq!(r.body["recipient"], json!("Chị Lan"));
    let text = r.body["text"].as_str().unwrap();
    assert!(
        text.starts_with("Chào Chị Lan,") && text.contains("\"Quán XRF\""),
        "{text}"
    );
    assert_eq!(r.body["steps"].as_array().unwrap().len(), 3);
    assert_eq!(r.body["manage_url"], Value::Null);
    // Không body ⇒ vẫn soạn được; Page đã tắt vẫn soạn được (nối lại là lúc cần).
    exec("UPDATE facebook_pages SET is_active = false WHERE page_id = 'xrfp'").await;
    let r = call(&a, Method::POST, &path, Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 200, "{}", r.body);
    // Body sai ⇒ 400; Page lạ ⇒ 404; id ngoài int4 ⇒ 404 (như các route Page khác); id chữ ⇒ 400.
    let r = call(
        &a,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({ "recipient": 5, "x": 1 })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 400, "{}", r.body);
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/pages/2147483647/admin-guide"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(r.status.as_u16(), 404);
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/pages/abc/admin-guide"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(r.status.as_u16(), 400);
    // Tính năng tổ chức tắt ⇒ 403.
    let off = app(false).await;
    assert_eq!(
        call(&off, Method::POST, &path, Some(ADMIN), Some(json!({})))
            .await
            .status,
        403
    );
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn link_chat_va_go_cong_khai() {
    setup().await;
    let a = app(true).await;
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/chat-links"),
        Some(ADMIN),
        Some(json!({ "name": "xrf quầy", "page_id": "xrfp" })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 201, "{}", r.body);
    let (id, code) = (
        r.body["id"].as_i64().unwrap(),
        r.body["code"].as_str().unwrap().to_owned(),
    );
    // Công khai, không đăng nhập: 302 sang Messenger, không lưu đệm, đếm lượt mở.
    let go = call(&a, Method::GET, &format!("{B}/go/{code}"), None, None).await;
    assert_eq!(go.status.as_u16(), 302);
    assert_eq!(go.headers.get("cache-control").unwrap(), "no-store");
    let loc = go.headers.get("location").unwrap().to_str().unwrap();
    assert!(loc.contains("xrfp") && loc.contains(&code), "{loc}");
    let list = call(&a, Method::GET, &format!("{B}/chat-links"), Some(ADMIN), None).await;
    assert_eq!(list.body["data"][0]["clicks"], 1);
    // Mã lạ ⇒ 404.
    let none = call(&a, Method::GET, &format!("{B}/go/khongco"), None, None).await;
    assert_eq!(none.status.as_u16(), 404);
    let r = call(
        &a,
        Method::PATCH,
        &format!("{B}/chat-links/{id}"),
        Some(ADMIN),
        Some(json!({ "name": "xrf quầy 2", "is_active": false })),
    )
    .await;
    assert_eq!((r.status.as_u16(), r.body["name"].as_str()), (200, Some("xrf quầy 2")));
    let r = call(&a, Method::DELETE, &format!("{B}/chat-links/{id}"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 204);
    let r = call(&a, Method::DELETE, &format!("{B}/chat-links/{id}"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 404);
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn luat_binh_luan_va_gui_hang_loat() {
    setup().await;
    let a = app(true).await;
    // Luật bình luận: tạo 201 (mặc định chế độ thử), thử khớp, xoá 204.
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/comment-rules"),
        Some(ADMIN),
        Some(json!({ "name": "xrf giá", "keywords": ["giá"] })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 201, "{}", r.body);
    assert_eq!(r.body["mode"], "test");
    let rule = r.body["id"].as_i64().unwrap();
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/comment-rules/dry-run"),
        Some(ADMIN),
        Some(json!({ "message": "cho mình xin giá", "page_id": "xrfp" })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 200, "{}", r.body);
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/comment-rules/dry-run"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(r.status.as_u16(), 400);
    let r = call(
        &a,
        Method::DELETE,
        &format!("{B}/comment-rules/{rule}"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(r.status.as_u16(), 204);

    // Gửi hàng loạt: nháp 201, xem trước, xoá 204; thiếu Page ⇒ 400.
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/broadcasts"),
        Some(ADMIN),
        Some(json!({ "name": "xrf báo lịch", "page_id": "xrfp", "text": "Chào {ten}" })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 201, "{}", r.body);
    let id = r.body["id"].as_i64().unwrap();
    assert_eq!(r.body["status"], "draft");
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/broadcasts/preview"),
        Some(ADMIN),
        Some(json!({ "page_id": "xrfp" })),
    )
    .await;
    assert_eq!(
        (r.status.as_u16(), r.body["eligible"].as_i64()),
        (200, Some(0)),
        "{}",
        r.body
    );
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/broadcasts"),
        Some(ADMIN),
        Some(json!({ "name": "xrf thiếu" })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 400);
    let r = call(
        &a,
        Method::GET,
        &format!("{B}/broadcasts/{id}/recipients"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(
        (r.status.as_u16(), r.body["data"].as_array().map(Vec::len)),
        (200, Some(0))
    );
    let r = call(&a, Method::DELETE, &format!("{B}/broadcasts/{id}"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 204);

    // tick: 200 `{ due, next_at }`; không có lượt nào ⇒ không tới giờ.
    let r = call(&a, Method::POST, &format!("{B}/tick"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 200, "{}", r.body);
    assert_eq!(r.body["due"], false);
    assert!(r.body["next_at"].is_null(), "{}", r.body);
    teardown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn tim_bai_cua_page_quyen_va_kiem_tham_so() {
    setup().await;
    let a = app(true).await;
    let id: i32 = {
        let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
        sqlx::query_scalar("SELECT id FROM facebook_pages WHERE page_id = 'xrfp'")
            .fetch_one(&mut c)
            .await
            .unwrap()
    };
    let path = format!("{B}/pages/{id}/posts");
    // Đăng nhập; mọi thành viên của tổ chức (không cần Quản trị) đều tìm được.
    assert_eq!(call(&a, Method::GET, &path, None, None).await.status, 401);
    // Tham số sai ⇒ 400 trước khi đụng Facebook.
    for q in ["?limit=0", "?limit=101", "?limit=abc"] {
        let r = call(&a, Method::GET, &format!("{path}{q}"), Some(ADMIN), None).await;
        assert_eq!(r.status.as_u16(), 400, "{q}: {}", r.body);
    }
    let long = "a".repeat(101);
    let r = call(&a, Method::GET, &format!("{path}?q={long}"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 400, "{}", r.body);
    // Page lạ ⇒ 404; id chữ ⇒ 400.
    let r = call(
        &a,
        Method::GET,
        &format!("{B}/pages/2147483647/posts"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(r.status.as_u16(), 404);
    let r = call(&a, Method::GET, &format!("{B}/pages/abc/posts"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 400);
    // Page đã tắt ⇒ 400 có câu tiếng Việt (chưa gọi Facebook).
    exec("UPDATE facebook_pages SET is_active = false WHERE page_id = 'xrfp'").await;
    let r = call(&a, Method::GET, &format!("{path}?q=gi%C3%A1"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 400, "{}", r.body);
    assert!(r.body.to_string().contains("chưa kết nối"), "{}", r.body);
    // Tính năng tổ chức tắt ⇒ 403.
    let off = app(false).await;
    assert_eq!(call(&off, Method::GET, &path, Some(ADMIN), None).await.status, 403);
    teardown().await;
}

/// Xoá Page đã gỡ (`POST /pages/:id/purge`): chỉ Quản trị; Page còn dùng ⇒ 409; xoá cấu hình riêng của Page (luật, kịch bản,
/// link chat, lượt gửi nháp), giữ luật «mọi Page», hội thoại + tin nhắn, lượt gửi đã xong; dòng Page ẩn khỏi danh sách nhưng còn
/// tên cho dữ liệu cũ; xoá lần nữa ⇒ 404.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "cần Postgres"]
async fn xoa_page_da_go_don_cau_hinh_giu_hoi_thoai() {
    setup().await;
    let a = app(true).await;
    let id: i32 = {
        let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
        sqlx::query_scalar("SELECT id FROM facebook_pages WHERE page_id = 'xrfp'")
            .fetch_one(&mut c)
            .await
            .unwrap()
    };
    let path = format!("{B}/pages/{id}/purge");
    // Đăng nhập + Quản trị; tính năng tổ chức tắt ⇒ 403.
    assert_eq!(call(&a, Method::POST, &path, None, None).await.status, 401);
    assert_eq!(call(&a, Method::POST, &path, Some(NOBODY), None).await.status, 403);
    let off = app(false).await;
    assert_eq!(call(&off, Method::POST, &path, Some(ADMIN), None).await.status, 403);
    // Page lạ ⇒ 404; id chữ ⇒ 400.
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/pages/2147483647/purge"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(r.status.as_u16(), 404, "{}", r.body);
    let r = call(&a, Method::POST, &format!("{B}/pages/abc/purge"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 400, "{}", r.body);
    // Còn đang dùng ⇒ 409 với câu tiếng Việt; chỉ TẮT mà còn token cũng là còn dùng.
    let r = call(&a, Method::POST, &path, Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 409, "{}", r.body);
    assert!(r.body.to_string().contains("Gỡ Fanpage"), "{}", r.body);
    exec("UPDATE facebook_pages SET is_active = false WHERE page_id = 'xrfp'").await;
    assert_eq!(
        call(&a, Method::POST, &path, Some(ADMIN), None).await.status.as_u16(),
        409
    );

    // Đã gỡ (tắt + hết token) và có đủ loại dữ liệu gắn Page.
    exec(
        "UPDATE facebook_pages SET token_enc = '', subscribed = false WHERE page_id = 'xrfp';
         INSERT INTO facebook_comment_rules (name, page_id, created_by) VALUES ('xrf luật riêng', 'xrfp', 9701), ('xrf luật mọi Page', NULL, 9701);
         INSERT INTO facebook_chat_links (code, name, page_id, created_by, updated_at) VALUES ('xrfcode1', 'xrf link', 'xrfp', 9701, now());
         INSERT INTO facebook_flows (name, page_id, trigger, steps, created_by, updated_at) VALUES ('xrf kịch bản', 'xrfp', 'keyword', '[]', 9701, now());
         INSERT INTO facebook_conversations (page_id, psid, customer_name, entry_link_id)
           SELECT 'xrfp', 'xrfpsid', 'Khách XRF', id FROM facebook_chat_links WHERE code = 'xrfcode1';
         INSERT INTO facebook_messages (conversation_id, mid, direction, text)
           SELECT id, 'xrfmid1', 'in', 'chào shop' FROM facebook_conversations WHERE page_id = 'xrfp';
         INSERT INTO facebook_flow_runs (flow_id, conversation_id, status, updated_at)
           SELECT f.id, c.id, 'waiting', now() FROM facebook_flows f, facebook_conversations c WHERE f.page_id = 'xrfp' AND c.page_id = 'xrfp';
         INSERT INTO facebook_broadcasts (name, page_id, text, status, created_by) VALUES
           ('xrf nháp', 'xrfp', 'x', 'draft', 9701), ('xrf đã gửi', 'xrfp', 'x', 'done', 9701), ('xrf hẹn giờ', 'xrfp', 'x', 'scheduled', 9701);",
    )
    .await;
    let r = call(&a, Method::POST, &path, Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 200, "{}", r.body);
    assert_eq!(
        (
            r.body["comment_rules"].as_u64(),
            r.body["flows"].as_u64(),
            r.body["chat_links"].as_u64(),
            r.body["broadcast_drafts"].as_u64(),
            r.body["broadcasts_cancelled"].as_u64()
        ),
        (Some(1), Some(1), Some(1), Some(1), Some(1)),
        "{}",
        r.body
    );
    let mut c = trinity_db::testing::connect_org1(&url()).await.unwrap();
    let n = |sql: &'static str| sqlx::query_scalar::<_, i64>(sql);
    let counts = (
        n("SELECT count(*) FROM facebook_comment_rules WHERE name LIKE 'xrf%'").fetch_one(&mut c).await.unwrap(),
        n("SELECT count(*) FROM facebook_flows WHERE page_id = 'xrfp'").fetch_one(&mut c).await.unwrap(),
        n("SELECT count(*) FROM facebook_flow_runs r JOIN facebook_conversations c ON c.id = r.conversation_id WHERE c.page_id = 'xrfp'")
            .fetch_one(&mut c)
            .await
            .unwrap(),
        n("SELECT count(*) FROM facebook_chat_links WHERE page_id = 'xrfp'").fetch_one(&mut c).await.unwrap(),
        n("SELECT count(*) FROM facebook_conversations WHERE page_id = 'xrfp' AND entry_link_id IS NULL")
            .fetch_one(&mut c)
            .await
            .unwrap(),
        n("SELECT count(*) FROM facebook_messages m JOIN facebook_conversations c ON c.id = m.conversation_id WHERE c.page_id = 'xrfp'")
            .fetch_one(&mut c)
            .await
            .unwrap(),
    );
    assert_eq!(
        counts,
        (1, 0, 0, 0, 1, 1),
        "còn luật mọi Page, hội thoại (bỏ gắn link) và tin nhắn"
    );
    let bc: Vec<(String, String)> =
        sqlx::query_as("SELECT name, status FROM facebook_broadcasts WHERE page_id = 'xrfp' ORDER BY status")
            .fetch_all(&mut c)
            .await
            .unwrap();
    assert_eq!(
        bc,
        vec![
            ("xrf hẹn giờ".to_owned(), "cancelled".to_owned()),
            ("xrf đã gửi".to_owned(), "done".to_owned())
        ]
    );
    // Dòng Page còn (giữ tên cho dữ liệu cũ) nhưng đã ẩn; có nhật ký.
    let (name, archived): (String, bool) =
        sqlx::query_as("SELECT name, archived_at IS NOT NULL FROM facebook_pages WHERE page_id = 'xrfp'")
            .fetch_one(&mut c)
            .await
            .unwrap();
    assert_eq!((name.as_str(), archived), ("Quán XRF", true));
    let audit: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM audit_logs WHERE action = 'purge' AND resource = 'facebook_pages' AND resource_id = $1",
    )
    .bind(id)
    .fetch_one(&mut c)
    .await
    .unwrap();
    assert_eq!(audit, 1);
    drop(c);
    // Danh sách Fanpage không còn Page này; xoá lần nữa, sửa hay gỡ ⇒ 404; không tạo được link chat mới cho Page đã xoá.
    let r = call(&a, Method::GET, &format!("{B}/pages"), Some(ADMIN), None).await;
    assert_eq!(r.status.as_u16(), 200);
    assert!(
        !r.body["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["page_id"] == "xrfp"),
        "{}",
        r.body
    );
    assert_eq!(
        call(&a, Method::POST, &path, Some(ADMIN), None).await.status.as_u16(),
        404
    );
    assert_eq!(
        call(&a, Method::DELETE, &format!("{B}/pages/{id}"), Some(ADMIN), None)
            .await
            .status
            .as_u16(),
        404
    );
    let r = call(
        &a,
        Method::POST,
        &format!("{B}/chat-links"),
        Some(ADMIN),
        Some(json!({ "name": "xrf link mới", "page_id": "xrfp" })),
    )
    .await;
    assert_eq!(r.status.as_u16(), 400, "{}", r.body);
    teardown().await;
}
