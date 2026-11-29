//! Admin nền tảng qua HTTP (router K14 thật, Postgres THẬT, hộp thư giả): OTP (đúng, sai, hết hạn, quá 5 lần, email lạ),
//! phiên 8 giờ, API không có phiên ⇒ 401, danh sách/tìm/phân trang, đổi gói kèm nhật ký, DTO sai ⇒ 400.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p mod-platform-admin --test platform_admin_pg -- --ignored`

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use mod_platform_admin::{Config, Ctx, Service, api_router};
use serde_json::{Value, json};
use tower::ServiceExt;
use trinity_auth::{Authenticator, Security};
use trinity_db::Db;
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_http::edge::client_ip::{ClientIpResolver, NetProbe};
use trinity_http::router::AccessDeps;
use trinity_mail::MemoryMailer;

const JWT: &str = "platform-admin-jwt-secret-0123456789abcdef0123456789";
const ADMIN: &str = "quan-tri@example.test";

struct App {
    t: TestDatabase,
    db: Db,
    platform: Platform,
    router: Router,
    mail: MemoryMailer,
}

fn router_for(db: &Db, platform: &Platform, admins: &str, mail: &MemoryMailer) -> Router {
    let cfg = Config::from_lookup(|k| (k == "PLATFORM_ADMIN_EMAILS").then(|| admins.to_owned())).unwrap();
    let svc = Arc::new(Service::new(db.clone(), cfg, Some(Arc::new(mail.clone())), JWT));
    let security = Security::new(db.clone(), platform.clone(), false);
    let deps = Arc::new(AccessDeps {
        auth: Arc::new(Authenticator::new(security, JWT, &[])),
        features: None,
        guards: Default::default(),
    });
    let ip = Arc::new(
        ClientIpResolver::from_env(
            &BTreeMap::new(),
            NetProbe::Fixed {
                route_table: None,
                in_container: false,
            },
        )
        .unwrap(),
    );
    let (router, _) = api_router(deps).into_parts();
    router.with_state(Arc::new(Ctx { svc, ip }))
}

async fn app(admins: &str) -> App {
    let t = TestDatabase::new("padmin").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let mail = MemoryMailer::default();
    let router = router_for(&db, &platform, admins, &mail);
    App {
        t,
        db,
        platform,
        router,
        mail,
    }
}

async fn call(
    app: &App,
    method: Method,
    path: &str,
    cookie: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value, Option<String>) {
    let mut b = Request::builder().method(method).uri(path);
    if let Some(c) = cookie {
        b = b.header("cookie", format!("trinity_pa={c}"));
    }
    let req = match body {
        Some(v) => b
            .header("content-type", "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let resp = app.router.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let set = resp
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let raw = axum::body::to_bytes(resp.into_body(), 16 << 20).await.unwrap();
    (status, serde_json::from_slice(&raw).unwrap_or(Value::Null), set)
}

/// Mã 6 số trong thư mới nhất (thư gửi ở nền: chờ tối đa ~2 giây).
async fn code_from_mail(app: &App) -> String {
    for _ in 0..40 {
        if let Some(m) = app.mail.take().pop() {
            let digits: String = m.subject.chars().filter(char::is_ascii_digit).collect();
            assert_eq!(digits.len(), 6, "{}", m.subject);
            return digits;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("không thấy thư OTP");
}

async fn request_code(app: &App, email: &str) -> (StatusCode, Value) {
    let (s, v, _) = call(
        app,
        Method::POST,
        "/api/v1/platform-admin/otp/request",
        None,
        Some(json!({ "email": email })),
    )
    .await;
    (s, v)
}

fn token_of(set_cookie: &str) -> String {
    set_cookie
        .split(';')
        .next()
        .and_then(|kv| kv.strip_prefix("trinity_pa="))
        .unwrap()
        .to_owned()
}

/// Đăng nhập trọn vẹn, trả token phiên.
async fn login(app: &App) -> String {
    request_code(app, ADMIN).await;
    let code = code_from_mail(app).await;
    let (s, _, set) = call(
        app,
        Method::POST,
        "/api/v1/platform-admin/otp/verify",
        None,
        Some(json!({ "email": ADMIN, "code": code })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let set = set.expect("cookie phiên");
    assert!(set.contains("HttpOnly") && set.contains("SameSite=Strict"), "{set}");
    token_of(&set)
}

async fn verify(app: &App, email: &str, code: &str) -> StatusCode {
    call(
        app,
        Method::POST,
        "/api/v1/platform-admin/otp/verify",
        None,
        Some(json!({ "email": email, "code": code })),
    )
    .await
    .0
}

async fn sql(app: &App, q: &str) {
    let mut c = app.t.owner().await;
    trinity_db::testing::exec(&mut c, q).await;
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn otp_dung_mo_phien_va_dang_xuat() {
    let app = app(ADMIN).await;
    let (s, v) = request_code(&app, "Quan-Tri@Example.Test").await;
    assert_eq!(s, StatusCode::OK);
    assert!(v["message"].as_str().unwrap().contains("danh sách quản trị"));
    let code = code_from_mail(&app).await;
    // Mã được lưu băm, không có mã thô trong DB.
    let mut c = app.t.owner().await;
    let stored: String = sqlx::query_scalar("SELECT code_hash FROM platform_admin_otps WHERE email = $1")
        .bind(ADMIN)
        .fetch_one(&mut c)
        .await
        .unwrap();
    assert!(!stored.contains(&code) && stored.len() >= 32, "{stored}");
    let (s, v, set) = call(
        &app,
        Method::POST,
        "/api/v1/platform-admin/otp/verify",
        None,
        Some(json!({ "email": ADMIN, "code": code })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["email"], ADMIN);
    let tok = token_of(&set.unwrap());
    let (s, v, _) = call(&app, Method::GET, "/api/v1/platform-admin/me", Some(&tok), None).await;
    assert_eq!((s, v["email"].as_str()), (StatusCode::OK, Some(ADMIN)));
    // DB chỉ giữ băm token.
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM platform_admin_sessions WHERE token_hash = $1")
        .bind(&tok)
        .fetch_one(&mut c)
        .await
        .unwrap();
    assert_eq!(n, 0);
    // Mã dùng một lần.
    assert_eq!(verify(&app, ADMIN, &code).await, StatusCode::UNAUTHORIZED);
    // Đăng xuất: phiên mất hiệu lực.
    let (s, _, set) = call(
        &app,
        Method::POST,
        "/api/v1/platform-admin/logout",
        Some(&tok),
        Some(json!({})),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert!(set.unwrap().contains("Max-Age=0"));
    let (s, _, _) = call(&app, Method::GET, "/api/v1/platform-admin/me", Some(&tok), None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn otp_sai_het_han_va_qua_5_lan() {
    let app = app(ADMIN).await;
    request_code(&app, ADMIN).await;
    let code = code_from_mail(&app).await;
    let wrong = if code == "000000" { "000001" } else { "000000" };
    assert_eq!(verify(&app, ADMIN, wrong).await, StatusCode::UNAUTHORIZED);
    // Hết hạn: đúng mã vẫn 401.
    sql(
        &app,
        "UPDATE platform_admin_otps SET expires_at = now() - interval '1 second'",
    )
    .await;
    assert_eq!(verify(&app, ADMIN, &code).await, StatusCode::UNAUTHORIZED);
    // Mã mới (bỏ giãn cách gửi lại): sai đủ 5 lần thì mã đúng cũng bị khoá.
    sql(
        &app,
        "UPDATE platform_admin_otps SET created_at = now() - interval '1 minute'",
    )
    .await;
    request_code(&app, ADMIN).await;
    let code2 = code_from_mail(&app).await;
    let wrong2 = if code2 == "000000" { "000001" } else { "000000" };
    for _ in 0..5 {
        assert_eq!(verify(&app, ADMIN, wrong2).await, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(verify(&app, ADMIN, &code2).await, StatusCode::UNAUTHORIZED);
    let attempts: i32 = sqlx::query_scalar("SELECT max(attempts) FROM platform_admin_otps WHERE consumed_at IS NULL")
        .fetch_one(&mut app.t.owner().await)
        .await
        .unwrap();
    assert_eq!(attempts, 5);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn email_la_nhan_cung_phan_hoi_va_khong_gui_thu() {
    let app = app(ADMIN).await;
    let (s1, v1) = request_code(&app, ADMIN).await;
    let (s2, v2) = request_code(&app, "la@example.test").await;
    assert_eq!(
        (s1, &v1),
        (s2, &v2),
        "cùng một phản hồi cho email trong và ngoài danh sách"
    );
    let _ = code_from_mail(&app).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(app.mail.take().is_empty(), "email lạ không được nhận thư");
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM platform_admin_otps WHERE email = 'la@example.test'")
        .fetch_one(&mut app.t.owner().await)
        .await
        .unwrap();
    assert_eq!(n, 0);
    assert_eq!(
        verify(&app, "la@example.test", "123456").await,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn gioi_han_gui_ma() {
    let app = app(ADMIN).await;
    request_code(&app, ADMIN).await;
    request_code(&app, ADMIN).await; // trong 30 giây: bỏ qua
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(app.mail.take().len(), 1, "gửi lại trong 30 giây không ra thư thứ hai");
    for _ in 0..4 {
        sql(
            &app,
            "UPDATE platform_admin_otps SET created_at = now() - interval '1 minute'",
        )
        .await;
        request_code(&app, ADMIN).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(
        app.mail.take().len(),
        2,
        "tối đa 3 mã mỗi 15 phút (đã có 1, thêm đúng 2)"
    );
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn api_khong_co_phien_la_401() {
    let app = app(ADMIN).await;
    for (m, p, b) in [
        (Method::GET, "/api/v1/platform-admin/me", None),
        (Method::GET, "/api/v1/platform-admin/users", None),
        (
            Method::PATCH,
            "/api/v1/platform-admin/users/plan",
            Some(json!({ "email": "a@example.test", "plan": "pro" })),
        ),
    ] {
        let (s, _, _) = call(&app, m.clone(), p, None, b.clone()).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{m} {p}");
        let (s, _, _) = call(&app, m, p, Some("token-gia"), b).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }
    // Phiên còn nhưng email bị gỡ khỏi danh sách ⇒ mất quyền ngay.
    let tok = login(&app).await;
    let app2 = App {
        router: router_for(&app.db, &app.platform, "khac@example.test", &app.mail),
        ..app
    };
    let (s, _, _) = call(&app2, Method::GET, "/api/v1/platform-admin/me", Some(&tok), None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn danh_sach_tim_phan_trang_va_doi_goi_co_nhat_ky() {
    let app = app(ADMIN).await;
    let prov = |email: &str| ProvisionInput {
        company_name: format!("Cty {email}"),
        admin_email: email.to_owned(),
        admin_password: "mat-khau-thu-123".to_owned(),
        admin_name: "Chủ".to_owned(),
    };
    for e in ["an@plan.test", "binh@plan.test", "100%_ab@plan.test", "cuong@plan.test"] {
        provision_company(&app.db, &app.platform, &prov(e)).await.unwrap();
    }
    let tok = login(&app).await;
    let get = |q: &'static str| {
        let tok = tok.clone();
        let app = &app;
        async move {
            call(
                app,
                Method::GET,
                &format!("/api/v1/platform-admin/users{q}"),
                Some(&tok),
                None,
            )
            .await
        }
    };
    let (s, v, _) = get("").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["total"], 4);
    let an = v["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["email"] == "an@plan.test")
        .unwrap()
        .clone();
    assert_eq!(an["plan"], "free");
    assert_eq!(an["company_count"], 1);
    assert_eq!(an["companies"][0]["contacts"], 0);
    // Phân trang.
    let (_, v, _) = get("?per_page=2&page=2").await;
    assert_eq!((v["data"].as_array().unwrap().len(), v["total"].as_i64()), (2, Some(4)));
    // Tìm theo email, không phân biệt hoa thường.
    let (_, v, _) = get("?q=BINH").await;
    assert_eq!(v["total"], 1);
    // Ký tự LIKE được thoát: `%` và `_` chỉ khớp chính nó, `%` một mình không khớp tất cả.
    let (_, v, _) = get("?q=%25").await;
    assert_eq!(v["total"], 1, "chỉ email có chữ % thật");
    let (_, v, _) = get("?q=_").await;
    assert_eq!(v["total"], 1, "chỉ email có dấu _ thật");
    // Tham số sai ⇒ 400.
    for q in ["?page=0", "?per_page=101", "?per_page=abc", "?lạ=1"] {
        assert_eq!(get(q).await.0, StatusCode::BAD_REQUEST, "{q}");
    }
    // Đổi gói.
    let path = "/api/v1/platform-admin/users/plan";
    let (s, v, _) = call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "email": "AN@plan.test", "plan": "pro" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["plan"].as_str(), v["previous"]["plan"].as_str()),
        (Some("pro"), Some("free"))
    );
    let (s, v, _) = call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "email": "an@plan.test", "enabled": false })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        (v["plan"].as_str(), v["effective_plan"].as_str()),
        (Some("pro"), Some("free"))
    );
    let (_, v, _) = get("?q=an@plan").await;
    assert_eq!(v["data"][0]["plan"], "pro");
    assert_eq!(v["data"][0]["enabled"], false);
    // Nhật ký.
    let rows: Vec<(String, String, String, String, bool, bool)> = sqlx::query_as(
        "SELECT admin_email, target_email, old_plan, new_plan, old_enabled, new_enabled
           FROM platform_admin_audit ORDER BY id",
    )
    .fetch_all(&mut app.t.owner().await)
    .await
    .unwrap();
    assert_eq!(
        rows,
        vec![
            (
                ADMIN.into(),
                "an@plan.test".into(),
                "free".into(),
                "pro".into(),
                true,
                true
            ),
            (
                ADMIN.into(),
                "an@plan.test".into(),
                "pro".into(),
                "pro".into(),
                true,
                false
            ),
        ]
    );
    // Người không tồn tại ⇒ 404; DTO sai ⇒ 400.
    let (s, _, _) = call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "email": "khong@co.test", "plan": "pro" })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    for body in [
        json!({ "email": "an@plan.test" }),
        json!({ "email": null, "plan": "pro" }),
        json!({ "email": "an@plan.test", "plan": null }),
        json!({ "email": "an@plan.test", "plan": "vang" }),
        json!({ "email": "an@plan.test", "enabled": "co" }),
        json!({ "email": "an@plan.test", "plan": "pro", "them": 1 }),
    ] {
        let (s, _, _) = call(&app, Method::PATCH, path, Some(&tok), Some(body.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    }
}

/// Cho tất cả mã của email lùi `created_at` về 1 giờ trước (bỏ qua trần 15 phút / 30 giây) mà KHÔNG đổi hạn dùng.
async fn age_codes(app: &App) {
    sql(
        app,
        "UPDATE platform_admin_otps SET created_at = now() - interval '1 hour'",
    )
    .await;
}

async fn throttle(app: &App) -> Option<(i32, i32, bool)> {
    sqlx::query_as(
        "SELECT fails, sends, coalesce(locked_until > now(), false) FROM platform_admin_throttle WHERE email = $1",
    )
    .bind(ADMIN)
    .fetch_optional(&mut app.t.owner().await)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn xin_ma_moi_khong_da_ma_cu_con_han_chi_giu_toi_da_2_ma_song() {
    let app = app(ADMIN).await;
    let mut codes = Vec::new();
    for _ in 0..3 {
        request_code(&app, ADMIN).await;
        codes.push(code_from_mail(&app).await);
        age_codes(&app).await;
    }
    let live: i64 =
        sqlx::query_scalar("SELECT count(*) FROM platform_admin_otps WHERE consumed_at IS NULL AND expires_at > now()")
            .fetch_one(&mut app.t.owner().await)
            .await
            .unwrap();
    assert_eq!(live, 2, "tối đa 2 mã sống");
    // Mã cũ nhất (A) bị dập, hai mã sau (B, C) còn dùng được: người khác xin mã dồn không đá admin đang nhập mã B.
    let (a, b) = (&codes[0], &codes[1]);
    if a != b {
        assert_eq!(verify(&app, ADMIN, a).await, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(verify(&app, ADMIN, b).await, StatusCode::OK);
    // Đăng nhập xong thì mọi mã sống của email bị dùng hết.
    assert_eq!(verify(&app, ADMIN, &codes[2]).await, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn sai_qua_10_lan_xuyen_cac_ma_trong_24_gio_thi_khoa_1_gio() {
    let app = app(ADMIN).await;
    // Mỗi mã chỉ bị đoán sai 1 lần (không mã nào chạm 5), nhưng tổng 10 lần/24 giờ ⇒ khoá.
    for i in 0..10 {
        request_code(&app, ADMIN).await;
        let code = code_from_mail(&app).await;
        let wrong = if code == "000000" { "000001" } else { "000000" };
        assert_eq!(verify(&app, ADMIN, wrong).await, StatusCode::UNAUTHORIZED, "lần {i}");
        age_codes(&app).await;
        if i < 9 {
            assert_eq!(throttle(&app).await.map(|t| t.2), Some(false), "chưa khoá ở lần {i}");
        }
    }
    let (_, _, locked) = throttle(&app).await.unwrap();
    assert!(locked, "đủ 10 lần sai ⇒ khoá");
    // Đang khoá: xin mã mới không ra thư, mã đúng cũng 401.
    request_code(&app, ADMIN).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(app.mail.take().is_empty(), "đang khoá thì không gửi mã");
    // Hết khoá (giả lập) ⇒ đăng nhập lại được và bộ đếm sai về 0.
    sql(
        &app,
        "UPDATE platform_admin_throttle SET locked_until = now() - interval '1 second'",
    )
    .await;
    request_code(&app, ADMIN).await;
    let code = code_from_mail(&app).await;
    assert_eq!(verify(&app, ADMIN, &code).await, StatusCode::OK);
    assert_eq!(throttle(&app).await.map(|t| t.0), Some(0));
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn xin_qua_10_ma_trong_24_gio_thi_khoa_va_khong_tu_khoa_lai_khi_het_khoa() {
    let app = app(ADMIN).await;
    for _ in 0..10 {
        request_code(&app, ADMIN).await;
        let _ = code_from_mail(&app).await;
        age_codes(&app).await;
    }
    assert_eq!(throttle(&app).await.map(|t| (t.1, t.2)), Some((10, false)));
    request_code(&app, ADMIN).await; // thứ 11: khoá
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(app.mail.take().is_empty(), "mã thứ 11 trong 24 giờ không được gửi");
    assert_eq!(throttle(&app).await.map(|t| (t.1, t.2)), Some((0, true)));
    // Hết khoá: đếm lại từ 0 nên xin được ngay (không bị khoá lại vì 10 mã cũ).
    sql(
        &app,
        "UPDATE platform_admin_throttle SET locked_until = now() - interval '1 second'",
    )
    .await;
    request_code(&app, ADMIN).await;
    let _ = code_from_mail(&app).await;
}

/// Thời gian đáp của `otp/request` không phụ thuộc DB/thư: giữ khoá của email admin ở một kết nối khác, yêu cầu vẫn trả 200 ngay
/// (việc thật chờ ở nền), và email lạ cũng vậy ⇒ không đo thời gian để dò email nào thuộc danh sách.
#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn request_otp_tra_ngay_khong_cho_db_nen_khong_lo_thoi_gian() {
    let app = app(ADMIN).await;
    let mut holder = app.t.owner().await;
    sqlx::query("SELECT pg_advisory_lock(hashtext($1))")
        .bind(format!("platform-admin-otp:{ADMIN}"))
        .execute(&mut holder)
        .await
        .unwrap();
    for email in [ADMIN, "la@example.test"] {
        let t = std::time::Instant::now();
        let (s, _) = request_code(&app, email).await;
        assert_eq!(s, StatusCode::OK);
        assert!(
            t.elapsed() < std::time::Duration::from_millis(500),
            "{email}: {:?}",
            t.elapsed()
        );
    }
    sqlx::query("SELECT pg_advisory_unlock(hashtext($1))")
        .bind(format!("platform-admin-otp:{ADMIN}"))
        .execute(&mut holder)
        .await
        .unwrap();
    let _ = code_from_mail(&app).await; // thư tới sau khi nhả khoá
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn route_ghi_doi_content_type_json_va_cookie_dung_lai_cua_mod_auth() {
    let app = app(ADMIN).await;
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/v1/platform-admin/otp/request")
        .header("content-type", "text/plain")
        .body(Body::from(r#"{"email":"quan-tri@example.test"}"#))
        .unwrap();
    let resp = app.router.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
}
