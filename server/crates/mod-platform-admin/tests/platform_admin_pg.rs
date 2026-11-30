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

/// "Trình duyệt": giữ cookie nonce của mã OTP vừa xin (cookie phiên truyền tay như trước).
#[derive(Default)]
struct Jar(std::sync::Mutex<Option<String>>);

struct App {
    jar: Jar,
    t: TestDatabase,
    db: Db,
    platform: Platform,
    router: Router,
    mail: MemoryMailer,
}

fn router_for(db: &Db, platform: &Platform, admins: &str, mail: &MemoryMailer) -> Router {
    router_for_pw(db, platform, admins, None, mail)
}

fn router_for_pw(db: &Db, platform: &Platform, admins: &str, hashes: Option<&str>, mail: &MemoryMailer) -> Router {
    let cfg = Config::from_lookup(|k| match k {
        "PLATFORM_ADMIN_EMAILS" => Some(admins.to_owned()),
        "PLATFORM_ADMIN_PASSWORD_HASHES" => hashes.map(str::to_owned),
        _ => None,
    })
    .unwrap();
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
    app_pw(admins, None).await
}

async fn app_pw(admins: &str, hashes: Option<&str>) -> App {
    let t = TestDatabase::new("padmin").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let mail = MemoryMailer::default();
    let router = router_for_pw(&db, &platform, admins, hashes, &mail);
    App {
        jar: Jar::default(),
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
    call_jar(app, &app.jar, method, path, cookie, body).await
}

/// Như [`call`] nhưng với một "trình duyệt" cụ thể: gửi kèm cookie nonce đang giữ, và cập nhật từ `Set-Cookie`.
async fn call_jar(
    app: &App,
    jar: &Jar,
    method: Method,
    path: &str,
    cookie: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value, Option<String>) {
    let mut b = Request::builder().method(method).uri(path);
    let mut cookies = Vec::new();
    if let Some(c) = cookie {
        cookies.push(format!("trinity_pa={c}"));
    }
    if let Some(n) = jar.0.lock().unwrap().clone() {
        cookies.push(format!("trinity_pa_otp={n}"));
    }
    if !cookies.is_empty() {
        b = b.header("cookie", cookies.join("; "));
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
    let sets: Vec<String> = resp
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(str::to_owned)
        .collect();
    for set in &sets {
        if let Some(kv) = set.split(';').next().and_then(|kv| kv.strip_prefix("trinity_pa_otp=")) {
            *jar.0.lock().unwrap() = (!kv.is_empty()).then(|| kv.to_owned());
        }
    }
    let raw = axum::body::to_bytes(resp.into_body(), 16 << 20).await.unwrap();
    (
        status,
        serde_json::from_slice(&raw).unwrap_or(Value::Null),
        sets.into_iter().next(),
    )
}

/// Mã 6 số trong thư mới nhất (thư gửi ở nền: chờ tối đa ~2 giây).
async fn code_from_mail(app: &App) -> String {
    for _ in 0..40 {
        if let Some(m) = app.mail.take().pop() {
            let digits: String = m.subject.chars().filter(char::is_ascii_digit).collect();
            assert_eq!(digits.len(), 8, "{}", m.subject);
            return digits;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("không thấy thư OTP");
}

async fn request_code(app: &App, email: &str) -> (StatusCode, Value) {
    request_code_jar(app, &app.jar, email).await
}

async fn request_code_jar(app: &App, jar: &Jar, email: &str) -> (StatusCode, Value) {
    let (s, v, _) = call_jar(
        app,
        jar,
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
    verify_jar(app, &app.jar, email, code).await
}

async fn verify_jar(app: &App, jar: &Jar, email: &str, code: &str) -> StatusCode {
    call_jar(
        app,
        jar,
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
    let wrong = if code == "00000000" { "00000001" } else { "00000000" };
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
    let wrong2 = if code2 == "00000000" { "00000001" } else { "00000000" };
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
        verify(&app, "la@example.test", "12345678").await,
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

/// Số mã đã gửi (dòng `platform_admin_otps`) của email admin.
async fn sent(app: &App) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM platform_admin_otps WHERE email = $1")
        .bind(ADMIN)
        .fetch_one(&mut app.t.owner().await)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn ma_chi_nhap_duoc_tu_trinh_duyet_da_xin_nonce() {
    let app = app(ADMIN).await;
    request_code(&app, ADMIN).await;
    let code = code_from_mail(&app).await;
    // Cookie nonce là httpOnly + Strict, DB chỉ giữ băm.
    let nonce = app.jar.0.lock().unwrap().clone().expect("cookie nonce");
    let stored: String = sqlx::query_scalar("SELECT nonce_hash FROM platform_admin_otps WHERE email = $1")
        .bind(ADMIN)
        .fetch_one(&mut app.t.owner().await)
        .await
        .unwrap();
    assert!(!stored.contains(&nonce) && stored.len() >= 32);
    // Không có nonce / nonce của trình duyệt khác ⇒ 401 dù mã ĐÚNG.
    let nobody = Jar::default();
    assert_eq!(verify_jar(&app, &nobody, ADMIN, &code).await, StatusCode::UNAUTHORIZED);
    let other = Jar::default();
    request_code_jar(&app, &other, "la@example.test").await; // trình duyệt khác cũng nhận một nonce
    assert!(
        other.0.lock().unwrap().is_some(),
        "email lạ cũng nhận cookie nonce (không lộ danh sách)"
    );
    assert_eq!(verify_jar(&app, &other, ADMIN, &code).await, StatusCode::UNAUTHORIZED);
    // Đúng trình duyệt ⇒ vào được; nonce bị xoá sau khi dùng.
    assert_eq!(verify(&app, ADMIN, &code).await, StatusCode::OK);
    assert!(app.jar.0.lock().unwrap().is_none());
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn ke_la_khong_khoa_duoc_admin_va_khong_dua_mat_ma_cua_admin() {
    let app = app(ADMIN).await;
    // Admin xin mã ở trình duyệt A.
    request_code(&app, ADMIN).await;
    let admin_code = code_from_mail(&app).await;
    age_codes(&app).await;
    // Kẻ lạ (trình duyệt B) xin mã cho email admin rồi nhập sai thật nhiều, dò cả mã của admin.
    let attacker = Jar::default();
    request_code_jar(&app, &attacker, ADMIN).await;
    let _attacker_code = code_from_mail(&app).await; // thư tới hộp của admin, kẻ lạ không thấy
    for _ in 0..30 {
        assert_eq!(
            verify_jar(&app, &attacker, ADMIN, &admin_code).await,
            StatusCode::UNAUTHORIZED,
            "mã của admin không nhập được từ trình duyệt của kẻ lạ"
        );
    }
    // Mã của kẻ lạ chết sau 5 lần sai; mã của admin không bị đụng tới.
    let (dead, admin_attempts): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE attempts >= 5), coalesce(max(attempts) FILTER (WHERE attempts < 5), 0)::bigint
           FROM platform_admin_otps WHERE email = $1",
    )
    .bind(ADMIN)
    .fetch_one(&mut app.t.owner().await)
    .await
    .unwrap();
    assert_eq!((dead, admin_attempts), (1, 0));
    // Không có khoá theo email nào: admin vẫn vào được bằng mã của mình, và vẫn xin được mã mới.
    assert_eq!(verify(&app, ADMIN, &admin_code).await, StatusCode::OK);
    age_codes(&app).await;
    request_code(&app, ADMIN).await;
    let again = code_from_mail(&app).await;
    assert_eq!(verify(&app, ADMIN, &again).await, StatusCode::OK);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn xin_ma_cua_so_truot_24_gio_khong_dat_lai_khi_het_han() {
    let app = app(ADMIN).await;
    // Gọi thẳng `issue_otp` (bỏ qua trần theo IP của route) để thử riêng trần theo email.
    let cfg = Config::from_lookup(|k| (k == "PLATFORM_ADMIN_EMAILS").then(|| ADMIN.to_owned())).unwrap();
    let svc = Service::new(app.db.clone(), cfg, Some(Arc::new(app.mail.clone())), JWT);
    for i in 0..30 {
        svc.issue_otp(ADMIN, &format!("nonce-{i}")).await.unwrap();
        age_codes(&app).await; // lùi 1 giờ: bỏ qua trần 15 phút/30 giây, vẫn trong cửa sổ 24 giờ
    }
    assert_eq!((sent(&app).await, app.mail.take().len()), (30, 30));
    svc.issue_otp(ADMIN, "nonce-31").await.unwrap(); // thứ 31: chặn lặng lẽ
    assert_eq!(
        (sent(&app).await, app.mail.take().len()),
        (30, 0),
        "mã thứ 31 trong 24 giờ không được gửi"
    );
    // Cửa sổ TRƯỢT: chỉ một mã già hơn 24 giờ trôi ra ⇒ đúng MỘT chỗ trống (không đặt lại cả bộ đếm).
    sql(
        &app,
        "UPDATE platform_admin_otps SET created_at = now() - interval '25 hours' WHERE id = (SELECT min(id) FROM platform_admin_otps)",
    )
    .await;
    svc.issue_otp(ADMIN, "nonce-32").await.unwrap();
    assert_eq!(app.mail.take().len(), 1);
    age_codes(&app).await;
    svc.issue_otp(ADMIN, "nonce-33").await.unwrap();
    assert!(app.mail.take().is_empty(), "chỉ nhả đúng một chỗ");
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn tran_theo_trinh_duyet_va_ma_cu_cung_trinh_duyet_chet() {
    let app = app(ADMIN).await;
    let cfg = Config::from_lookup(|k| (k == "PLATFORM_ADMIN_EMAILS").then(|| ADMIN.to_owned())).unwrap();
    let svc = Service::new(app.db.clone(), cfg, Some(Arc::new(app.mail.clone())), JWT);
    svc.issue_otp(ADMIN, "trinh-duyet-a").await.unwrap();
    back40(&app).await;
    svc.issue_otp(ADMIN, "trinh-duyet-a").await.unwrap();
    back40(&app).await;
    svc.issue_otp(ADMIN, "trinh-duyet-a").await.unwrap();
    back40(&app).await;
    assert_eq!(app.mail.take().len(), 3);
    // Mã cũ chưa dùng của cùng trình duyệt đã chết, chỉ mã mới nhất còn sống.
    let alive: i64 = sqlx::query_scalar("SELECT count(*) FROM platform_admin_otps WHERE attempts < 5")
        .fetch_one(&mut app.t.owner().await)
        .await
        .unwrap();
    assert_eq!(alive, 1);
    // Trần 3 mã chưa dùng / 15 phút cho MỘT trình duyệt: mã thứ 4 bị chặn lặng lẽ...
    svc.issue_otp(ADMIN, "trinh-duyet-a").await.unwrap();
    assert!(app.mail.take().is_empty());
    // ...nhưng trình duyệt khác (cùng email) vẫn xin được, trần theo email là 6.
    svc.issue_otp(ADMIN, "trinh-duyet-b").await.unwrap();
    assert_eq!(app.mail.take().len(), 1);
}

async fn back40(app: &App) {
    sql(
        app,
        "UPDATE platform_admin_otps SET created_at = created_at - interval '40 seconds'",
    )
    .await;
}

async fn company_count(app: &App, tok: &str) -> (i64, usize) {
    let (s, v, _) = call(
        app,
        Method::GET,
        "/api/v1/platform-admin/users?q=chu%40x.test",
        Some(tok),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    (
        v["data"][0]["company_count"].as_i64().unwrap(),
        v["data"][0]["companies"].as_array().unwrap().len(),
    )
}

/// Danh sách công ty sở hữu cùng bộ lọc với `count_owned_orgs`: công ty đã xoá / thành viên bị gỡ không hiện (và không tính vào trần).
#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn danh_sach_cong_ty_so_huu_bo_cong_ty_da_xoa_nhu_count_owned_orgs() {
    let app = app(ADMIN).await;
    let r = provision_company(
        &app.db,
        &app.platform,
        &ProvisionInput {
            company_name: "Cty X".into(),
            admin_email: "chu@x.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ X".into(),
        },
    )
    .await
    .unwrap();
    let tok = login(&app).await;
    assert_eq!(company_count(&app, &tok).await, (1, 1));
    let mut pc = app.db.platform().acquire().await.unwrap();
    // Enterprise: không đếm khách (null + không giới hạn); Free: đếm có trần.
    let company = |v: &Value| v["data"][0]["companies"][0].clone();
    let (_, v, _) = call(
        &app,
        Method::GET,
        "/api/v1/platform-admin/users?q=chu%40x.test",
        Some(&tok),
        None,
    )
    .await;
    assert_eq!(
        (
            company(&v)["contacts_unlimited"].clone(),
            company(&v)["contacts"].is_number()
        ),
        (json!(false), true)
    );
    trinity_db::plans::set_plan(&mut pc, "chu@x.test", trinity_db::plans::Plan::Enterprise, true, "test")
        .await
        .unwrap();
    let (_, v, _) = call(
        &app,
        Method::GET,
        "/api/v1/platform-admin/users?q=chu%40x.test",
        Some(&tok),
        None,
    )
    .await;
    assert_eq!(
        (
            company(&v)["contacts_unlimited"].clone(),
            company(&v)["contacts"].clone()
        ),
        (json!(true), Value::Null)
    );
    assert_eq!(
        trinity_db::plans::count_owned_orgs(&mut pc, r.admin_user_id)
            .await
            .unwrap(),
        1
    );
    sqlx::query("UPDATE orgs SET status = 'deleted', deleted_at = now() WHERE id = $1")
        .bind(i64::from(r.company.id()))
        .execute(&mut *pc)
        .await
        .unwrap();
    // Cùng một bộ lọc: danh sách và bộ đếm đều không còn công ty đã xoá.
    assert_eq!(
        trinity_db::plans::count_owned_orgs(&mut pc, r.admin_user_id)
            .await
            .unwrap(),
        0
    );
    assert_eq!(company_count(&app, &tok).await, (0, 0));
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

/// Giá trị thử nghiệm sinh tại chỗ (không phải mật khẩu thật của ai).
const TEST_PW: &str = "mat-khau-chi-de-thu-nghiem-1";

async fn pw_login(app: &App, email: &str, pw: &str) -> (StatusCode, Value, Option<String>) {
    call(
        app,
        Method::POST,
        "/api/v1/platform-admin/password/login",
        None,
        Some(json!({ "email": email, "password": pw })),
    )
    .await
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn mat_khau_dung_mo_phien_sai_va_email_la_cung_mot_loi() {
    let hash = bcrypt::hash(TEST_PW, 4).unwrap();
    // Admin thứ hai không có băm; email ngoài danh sách không có phiên.
    let app = app_pw(&format!("{ADMIN},khac@example.test"), Some(&format!("{ADMIN}:{hash}"))).await;
    let (s, v, _) = call(&app, Method::GET, "/api/v1/platform-admin/methods", None, None).await;
    assert_eq!((s, v), (StatusCode::OK, json!({"otp": true, "password": true})));

    let (s, v, set) = pw_login(&app, "Quan-Tri@Example.test", TEST_PW).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["email"], ADMIN);
    let set = set.expect("cookie phiên");
    assert!(
        set.contains("HttpOnly") && set.contains("SameSite=Strict") && set.contains("Max-Age=28800"),
        "{set}"
    );
    let (s, me, _) = call(
        &app,
        Method::GET,
        "/api/v1/platform-admin/me",
        Some(&token_of(&set)),
        None,
    )
    .await;
    assert_eq!((s, me["email"].as_str()), (StatusCode::OK, Some(ADMIN)));

    let (s1, v1, c1) = pw_login(&app, ADMIN, "sai-mat-khau").await;
    let (s2, v2, _) = pw_login(&app, "khac@example.test", TEST_PW).await; // admin không có băm
    let (s3, v3, _) = pw_login(&app, "la@example.test", TEST_PW).await; // ngoài danh sách
    assert_eq!(
        (s1, s2, s3),
        (
            StatusCode::UNAUTHORIZED,
            StatusCode::UNAUTHORIZED,
            StatusCode::UNAUTHORIZED
        )
    );
    assert_eq!(v1, v2);
    assert_eq!(v2, v3);
    assert!(c1.is_none(), "đăng nhập sai không đặt cookie");
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn mat_khau_tat_khi_env_trong_va_methods_bao_false() {
    let app = app(ADMIN).await;
    let (_, v, _) = call(&app, Method::GET, "/api/v1/platform-admin/methods", None, None).await;
    assert_eq!(v, json!({"otp": true, "password": false}));
    let (s, _, set) = pw_login(&app, ADMIN, TEST_PW).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert!(set.is_none());
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn mat_khau_sai_qua_so_lan_thi_429_va_chan_dung_mat_khau_dung() {
    let hash = bcrypt::hash(TEST_PW, 4).unwrap();
    let app = app_pw(ADMIN, Some(&format!("{ADMIN}:{hash}"))).await;
    for _ in 0..mod_platform_admin::service::MAX_PASSWORD_PER_EMAIL_IP_HOUR {
        assert_eq!(pw_login(&app, ADMIN, "sai").await.0, StatusCode::UNAUTHORIZED);
    }
    // Quá trần: kể cả mật khẩu đúng cũng bị chặn.
    assert_eq!(pw_login(&app, ADMIN, TEST_PW).await.0, StatusCode::TOO_MANY_REQUESTS);
    // DTO sai ⇒ 400.
    let (s, _, _) = call(
        &app,
        Method::POST,
        "/api/v1/platform-admin/password/login",
        None,
        Some(json!({ "email": ADMIN })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn dat_xoa_han_goi_nguoi_dung_co_nhat_ky() {
    let app = app(ADMIN).await;
    provision_company(
        &app.db,
        &app.platform,
        &ProvisionInput {
            company_name: "Cty han".into(),
            admin_email: "han@plan.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    let tok = login(&app).await;
    let path = "/api/v1/platform-admin/users/plan";
    let patch = |body: Value| {
        let tok = tok.clone();
        let app = &app;
        async move { call(app, Method::PATCH, path, Some(&tok), Some(body)).await }
    };
    // Đặt hạn ở tương lai cho gói Pro.
    let (s, v, _) =
        patch(json!({ "email": "han@plan.test", "plan": "pro", "expires_at": "2099-12-31T23:59:59+07:00" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["effective_plan"].as_str(), v["expired"].as_bool()),
        (Some("pro"), Some(false))
    );
    assert_eq!(v["plan_expires_at"], "2099-12-31T16:59:59Z");
    // Hạn đã qua ⇒ tính Free (dữ liệu giữ: plan vẫn là pro).
    let (s, v, _) = patch(json!({ "email": "han@plan.test", "expires_at": "2020-01-01T00:00:00Z" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["plan"].as_str(), v["effective_plan"].as_str(), v["expired"].as_bool()),
        (Some("pro"), Some("free"), Some(true))
    );
    let (_, list, _) = call(
        &app,
        Method::GET,
        "/api/v1/platform-admin/users?q=han",
        Some(&tok),
        None,
    )
    .await;
    let u = &list["data"][0];
    assert_eq!(
        (u["effective_plan"].as_str(), u["expired"].as_bool()),
        (Some("free"), Some(true)),
        "{u}"
    );
    // Xoá hạn ⇒ trở lại ngay.
    let (s, v, _) = patch(json!({ "email": "han@plan.test", "expires_at": null })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["effective_plan"].as_str(), v["plan_expires_at"].is_null()),
        (Some("pro"), true)
    );
    // Nhật ký: hai lần đổi hạn ghi `user_expiry`, một lần đổi gói ghi `user_plan`.
    let mut c = app.t.owner().await;
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT action, target_email FROM platform_admin_audit WHERE target_email = 'han@plan.test' ORDER BY id",
    )
    .fetch_all(&mut c)
    .await
    .unwrap();
    let actions: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    assert_eq!(actions, ["user_plan", "user_expiry", "user_expiry", "user_expiry"]);
    // DTO sai ⇒ 400.
    for body in [
        json!({ "email": "han@plan.test", "expires_at": "hom-qua" }),
        json!({ "email": "han@plan.test", "expires_at": 5 }),
    ] {
        assert_eq!(patch(body).await.0, StatusCode::BAD_REQUEST);
    }
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn trang_cong_ty_goi_thuc_te_dat_xoa_ghi_de_co_nhat_ky() {
    let app = app(ADMIN).await;
    trinity_db::plans::set_limits_enabled(true);
    let r = provision_company(
        &app.db,
        &app.platform,
        &ProvisionInput {
            company_name: "Công ty Ghi đè".into(),
            admin_email: "gd@plan.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    let org = r.company.id();
    // Lời mời đang chờ của công ty KHÁC không được tính vào người dùng của công ty này.
    let other = provision_company(
        &app.db,
        &app.platform,
        &ProvisionInput {
            company_name: "Cty khác".into(),
            admin_email: "khac@plan.test".into(),
            admin_password: "mat-khau-thu-123".into(),
            admin_name: "Chủ".into(),
        },
    )
    .await
    .unwrap();
    sql(
        &app,
        &format!(
            "INSERT INTO org_invitations (org_id, email, token_hash, expires_at, invited_by, role)
             VALUES ({}, 'cho@x.test', 'h-khac', now() + interval '1 day', {}, 'member')",
            other.company.id(),
            other.admin_user_id
        ),
    )
    .await;
    let tok = login(&app).await;
    let orgs = |q: &'static str| {
        let tok = tok.clone();
        let app = &app;
        async move {
            call(
                app,
                Method::GET,
                &format!("/api/v1/platform-admin/orgs{q}"),
                Some(&tok),
                None,
            )
            .await
        }
    };
    // Không có phiên ⇒ 401.
    assert_eq!(
        call(&app, Method::GET, "/api/v1/platform-admin/orgs", None, None)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let find = |v: &Value| {
        v["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["org_id"] == org)
            .unwrap()
            .clone()
    };
    let (s, v, _) = orgs("").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let o = find(&v);
    assert_eq!(o["name"], "Công ty Ghi đè");
    assert_eq!(o["status"], "active");
    assert_eq!(o["owner_email"], "gd@plan.test");
    // Chưa ghi đè ⇒ theo gói chủ (Free): người dùng 1/3, nguồn owner.
    assert_eq!(
        (
            o["plan"].as_str(),
            o["source"].as_str(),
            o["users"].as_i64(),
            o["max_users"].as_i64()
        ),
        (Some("free"), Some("owner"), Some(1), Some(3)),
        "{o}"
    );
    // Tìm theo tên.
    assert_eq!(orgs("?q=ghi%20%C4%91%C3%A8").await.1["total"], 1);
    // Đặt ghi đè Pro: gói thực tế Pro, nguồn override, hạn mức 30 người.
    let path = "/api/v1/platform-admin/orgs/plan";
    let (s, v, _) = call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "org_id": org, "plan": "pro" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["plan"].as_str(), v["source"].as_str()),
        (Some("pro"), Some("override"))
    );
    let o = find(&orgs("").await.1);
    assert_eq!(
        (o["plan"].as_str(), o["source"].as_str(), o["max_users"].as_i64()),
        (Some("pro"), Some("override"), Some(30))
    );
    // `mac_dinh` = không ghi đè.
    let (s, v, _) = call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "org_id": org, "plan": "mac_dinh" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["source"], "owner");
    // Xoá ghi đè (null) ⇒ dòng settings biến mất, theo gói chủ.
    call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "org_id": org, "plan": "enterprise" })),
    )
    .await;
    let (s, v, _) = call(
        &app,
        Method::PATCH,
        path,
        Some(&tok),
        Some(json!({ "org_id": org, "plan": null })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (v["plan"].as_str(), v["source"].as_str(), v["override"].is_null()),
        (Some("free"), Some("owner"), true)
    );
    // Công ty 1 không có dòng ⇒ custom (như cũ): hạn mức như Enterprise, nguồn override.
    let (_, v, _) = orgs("?per_page=100").await;
    let o1 = v["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["org_id"] == 1)
        .expect("công ty 1");
    assert_eq!(
        (o1["plan"].as_str(), o1["source"].as_str()),
        (Some("custom"), Some("override")),
        "{o1}"
    );
    assert!(o1["max_users"].is_null());
    // Công ty không có ⇒ 404; DTO sai ⇒ 400.
    assert_eq!(
        call(
            &app,
            Method::PATCH,
            path,
            Some(&tok),
            Some(json!({ "org_id": 99999, "plan": "pro" }))
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    for body in [
        json!({ "org_id": org }),
        json!({ "org_id": 0, "plan": "pro" }),
        json!({ "org_id": org, "plan": "vang" }),
        json!({ "org_id": org, "plan": 3 }),
        json!({ "org_id": org, "plan": "pro", "them": 1 }),
    ] {
        let (s, _, _) = call(&app, Method::PATCH, path, Some(&tok), Some(body.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    }
    // Nhật ký: bốn lần đổi ghi đè (pro, mac_dinh, enterprise, xoá), mỗi lần có công ty + giá trị cũ/mới.
    let mut c = app.t.owner().await;
    let rows: Vec<(i64, serde_json::Value)> =
        sqlx::query_as("SELECT target_org_id, detail FROM platform_admin_audit WHERE action = 'org_plan' ORDER BY id")
            .fetch_all(&mut c)
            .await
            .unwrap();
    assert_eq!(rows.len(), 4);
    assert!(rows.iter().all(|r| r.0 == i64::from(org)));
    assert_eq!(rows[3].1, json!({ "old": "enterprise", "new": null }));
}
