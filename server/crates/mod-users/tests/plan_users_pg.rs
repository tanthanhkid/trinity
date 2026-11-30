//! Gói dịch vụ x quản lý người dùng (docs/goi-dich-vu.md), router K14 thật + Postgres THẬT. Tệp riêng (một binary) vì bật công tắc
//! giới hạn gói là toàn tiến trình, không để lọt sang các ca khác.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p mod-users --test plan_users_pg -- --ignored`

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use tower::ServiceExt;
use trinity_auth::jwt::{self, Claims};
use trinity_auth::{Authenticator, Security};
use trinity_db::plans::{self, Plan};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_db::{CompanyRef, Db};
use trinity_http::router::AccessDeps;

const JWT: &str = "plan-users-jwt-secret-0123456789abcdef0123456789";

struct App {
    t: TestDatabase,
    db: Db,
    users: Router,
    a: CompanyRef,
    b: CompanyRef,
    owner_a: i32,
    owner_b: i32,
}

async fn app() -> App {
    plans::set_limits_enabled(true);
    let t = TestDatabase::new("planusers").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let prov = |name: &str, email: &str| ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email.to_owned(),
        admin_password: "password-123".to_owned(),
        admin_name: format!("Chủ {name}"),
    };
    let ra = provision_company(&db, &platform, &prov("A", "chu-a@plan.test"))
        .await
        .unwrap();
    let rb = provision_company(&db, &platform, &prov("B", "chu-b@plan.test"))
        .await
        .unwrap();
    let security = Security::new(db.clone(), platform.clone(), false);
    let deps = Arc::new(AccessDeps {
        auth: Arc::new(Authenticator::new(security.clone(), JWT, &[])),
        features: None,
        guards: Default::default(),
    });
    let ctx = Arc::new(mod_users::Ctx {
        db: db.clone(),
        platform: platform.clone(),
        security,
    });
    let (users, _) = mod_users::api_router(deps).into_parts();
    App {
        t,
        users: users.with_state(ctx),
        db,
        a: ra.company,
        b: rb.company,
        owner_a: ra.admin_user_id,
        owner_b: rb.admin_user_id,
    }
}

async fn call(app: &App, method: Method, path: &str, who: (i32, CompanyRef), body: Value) -> (StatusCode, Value) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let tok = jwt::sign(
        &Claims::access(
            i64::from(who.0),
            &format!("u{}@plan.test", who.0),
            None,
            Some(i64::from(who.1.id())),
            now,
        ),
        JWT,
    )
    .unwrap();
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("authorization", format!("Bearer {tok}"))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.users.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let raw = axum::body::to_bytes(resp.into_body(), 16 << 20).await.unwrap();
    (status, serde_json::from_slice(&raw).unwrap_or(Value::Null))
}

async fn tscalar<T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin>(
    db: &Db,
    c: CompanyRef,
    sql: &str,
) -> T {
    let mut conn = db.tenant(c).await.unwrap().acquire().await.unwrap();
    sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
        .fetch_one(&mut *conn)
        .await
        .expect(sql)
}

async fn add_member(app: &App, c: CompanyRef, email: &str) -> i32 {
    tscalar(
        &app.db,
        c,
        &format!("INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ('{email}', '', '{email}', now()) RETURNING id"),
    )
    .await
}

async fn set_plan(app: &App, email: &str, plan: Plan) {
    let mut c = app.db.platform().acquire().await.unwrap();
    plans::set_plan(&mut c, email, plan, true, "test").await.unwrap();
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn doi_email_trung_dong_goi_dat_san_thi_giu_goi_cao_hon_va_co_nhat_ky() {
    let app = app().await;
    let m = add_member(&app, app.a, "cu@plan.test").await;
    set_plan(&app, "cu@plan.test", Plan::Pro).await;
    // Có sẵn dòng gói đặt tay cho email đích (Enterprise, cao hơn Pro của người dùng): giữ gói CAO HƠN (Enterprise).
    set_plan(&app, "moi@plan.test", Plan::Enterprise).await;
    let (s, body) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/users/{m}"),
        (app.owner_a, app.a),
        json!({ "email": "Moi@Plan.Test" }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let mut c = app.t.owner().await;
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT email, plan FROM user_plans WHERE email LIKE '%@plan.test' AND email <> 'chu-a@plan.test' AND email <> 'chu-b@plan.test' ORDER BY email")
        .fetch_all(&mut c)
        .await
        .unwrap();
    assert_eq!(
        rows,
        vec![("moi@plan.test".to_owned(), "enterprise".to_owned())],
        "giữ gói cao hơn trong hai dòng, dòng email cũ mất"
    );
    // Nhật ký: ai đổi, email nào, từ gói nào sang gói nào.
    let (admin, target, old, new, action): (String, String, Option<String>, String, String) = sqlx::query_as(
        "SELECT admin_email, target_email, old_plan, new_plan, action FROM platform_admin_audit ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&mut c)
    .await
    .unwrap();
    assert!(
        admin.contains(&format!("user#{}", app.owner_a)) && admin.contains("cu@plan.test -> moi@plan.test"),
        "{admin}"
    );
    assert_eq!(
        (target.as_str(), old.as_deref(), new.as_str()),
        ("moi@plan.test", Some("enterprise"), "enterprise")
    );
    assert_eq!(action, "email_change");
    let mut p = app.db.platform().acquire().await.unwrap();
    assert_eq!(
        plans::plan_of_email(&mut p, "moi@plan.test").await.unwrap().plan,
        Plan::Enterprise
    );
    drop(p);
    drop(c);

    // Ngược lại: người dùng Enterprise, dòng đặt sẵn Pro ⇒ vẫn Enterprise (gói của người dùng, kèm hạn của họ).
    let m2 = add_member(&app, app.a, "cu2@plan.test").await;
    set_plan(&app, "cu2@plan.test", Plan::Enterprise).await;
    set_plan(&app, "moi2@plan.test", Plan::Pro).await;
    let (s, body) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/users/{m2}"),
        (app.owner_a, app.a),
        json!({ "email": "moi2@plan.test" }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let mut p = app.db.platform().acquire().await.unwrap();
    assert_eq!(
        plans::plan_of_email(&mut p, "moi2@plan.test").await.unwrap().plan,
        Plan::Enterprise
    );
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn chuyen_quyen_chu_chi_khi_nguoi_nhan_con_cho_cong_ty_theo_goi() {
    let app = app().await;
    // Chủ B (Free, đang sở hữu 1 công ty) là thành viên của công ty A.
    let ob = app.owner_b;
    {
        let mut o = app.t.owner().await;
        sqlx::query(AssertSqlSafe(format!(
            "INSERT INTO org_members (org_id, user_id, role) VALUES ({}, {ob}, 'member')",
            app.a.id()
        )))
        .execute(&mut o)
        .await
        .unwrap();
    }
    let (s, body) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        (app.owner_a, app.a),
        json!({ "user_id": ob }),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"], "plan_limit_companies", "{body}");
    let role: String = tscalar(
        &app.db,
        app.a,
        &format!(
            "SELECT role FROM org_members WHERE org_id = trinity_org_id() AND user_id = {}",
            app.owner_a
        ),
    )
    .await;
    assert_eq!(role, "owner", "không đổi gì khi bị chặn");
    // Nâng người nhận lên Pro (3 công ty) ⇒ chuyển được.
    set_plan(&app, "chu-b@plan.test", Plan::Pro).await;
    let (s, body) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        (app.owner_a, app.a),
        json!({ "user_id": ob }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let _ = app.b;
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn doi_email_kem_trang_thai_sai_thi_khong_doi_gi() {
    let app = app().await;
    let m = add_member(&app, app.a, "giu@plan.test").await;
    set_plan(&app, "giu@plan.test", Plan::Pro).await;
    let (s, body) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/users/{m}"),
        (app.owner_a, app.a),
        json!({ "email": "doi-roi@plan.test", "status": "bogus" }),
    )
    .await;
    assert!(s.is_client_error(), "{s} {body}");
    let email: String = tscalar(&app.db, app.a, &format!("SELECT email FROM users WHERE id = {m}")).await;
    assert_eq!(
        email, "giu@plan.test",
        "email KHÔNG được đổi khi phần còn lại không áp được"
    );
    let mut p = app.db.platform().acquire().await.unwrap();
    assert_eq!(
        plans::plan_of_email(&mut p, "giu@plan.test").await.unwrap().plan,
        Plan::Pro,
        "gói vẫn ở email cũ"
    );
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn chuyen_quyen_chu_cho_nguoi_goi_thap_hon_bi_tu_choi_409() {
    let app = app().await;
    set_plan(&app, "chu-a@plan.test", Plan::Pro).await;
    // Thành viên Free chưa làm chủ công ty nào (còn chỗ), được thêm active vào A.
    let m = add_member(&app, app.a, "thap@plan.test").await;
    let (s, body) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        (app.owner_a, app.a),
        json!({ "user_id": m }),
    )
    .await;
    assert_eq!(s, StatusCode::CONFLICT, "{body}");
    let msg = body.to_string();
    assert!(
        msg.contains("Free") && msg.contains("50") && msg.contains("nâng gói"),
        "{msg}"
    );
    let role: String = tscalar(
        &app.db,
        app.a,
        &format!(
            "SELECT role FROM org_members WHERE org_id = trinity_org_id() AND user_id = {}",
            app.owner_a
        ),
    )
    .await;
    assert_eq!(role, "owner", "không đổi gì khi bị từ chối");
    // Nâng người nhận lên Pro ⇒ chuyển được.
    set_plan(&app, "thap@plan.test", Plan::Pro).await;
    let (s, body) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        (app.owner_a, app.a),
        json!({ "user_id": m }),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
}

#[tokio::test]
#[ignore = "cần Postgres: xem đầu tệp"]
async fn moc_rollout_ghi_o_migration_va_nguoi_tao_moi_co_dong_free() {
    let app = app().await;
    let mut c = app.t.owner().await;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM plan_rollout WHERE id = 1")
        .fetch_one(&mut c)
        .await
        .unwrap();
    assert_eq!(n, 1, "migration 0039 phải tự ghi mốc");
    let (s, body) = call(
        &app,
        Method::POST,
        "/api/v1/users",
        (app.owner_a, app.a),
        json!({ "email": "Moi-Tao@Plan.Test", "full_name": "Mới", "password": "password-123" }),
    )
    .await;
    assert!(s.is_success(), "{s} {body}");
    let (plan, by): (String, String) =
        sqlx::query_as("SELECT plan, updated_by FROM user_plans WHERE email = 'moi-tao@plan.test'")
            .fetch_one(&mut c)
            .await
            .unwrap();
    assert_eq!((plan.as_str(), by.as_str()), ("free", "signup"));
}
