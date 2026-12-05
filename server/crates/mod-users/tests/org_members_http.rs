//! Ba vai trò kiểu Claude Team qua HTTP (PR C): router K14 thật (mod-users + route tổ chức của mod-auth + khách hàng), Postgres
//! THẬT, mỗi ca một DB trống riêng có hai tổ chức A và B.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/trinity_<tên> cargo test -p mod-users --test org_members_http -- --ignored --test-threads=1`

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use tower::ServiceExt;
use trinity_auth::jwt::{self, Claims};
use trinity_auth::{Authenticator, Security};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_db::{CompanyRef, Db};
use trinity_http::edge::client_ip::{ClientIpResolver, NetProbe};
use trinity_http::router::AccessDeps;

const JWT: &str = "org-roles-jwt-secret-0123456789abcdef0123456789";

struct App {
    _t: TestDatabase,
    db: Db,
    users: Router,
    auth: Router,
    contacts: Router,
    a: CompanyRef,
    b: CompanyRef,
    owner_a: i32,
    owner_b: i32,
}

async fn tsql(db: &Db, c: CompanyRef, sql: &str) {
    let mut conn = db.tenant(c).await.unwrap().acquire().await.unwrap();
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(&mut *conn)
        .await
        .expect(sql);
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

async fn app() -> App {
    let t = TestDatabase::new("orgroles").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let prov = |name: &str, email: &str| ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email.to_owned(),
        admin_password: "password-123".to_owned(),
        admin_name: format!("Chủ {name}"),
    };
    let ra = provision_company(&db, &platform, &prov("A", "chu-a@org.test"))
        .await
        .unwrap();
    let rb = provision_company(&db, &platform, &prov("B", "chu-b@org.test"))
        .await
        .unwrap();
    let security = Security::new(db.clone(), platform.clone(), false);
    let authn = Arc::new(Authenticator::new(security.clone(), JWT, &[]));
    let deps = Arc::new(AccessDeps {
        auth: authn.clone(),
        features: None,
        guards: Default::default(),
    });
    let users_ctx = Arc::new(mod_users::Ctx {
        db: db.clone(),
        platform: platform.clone(),
        security: security.clone(),
    });
    let cfg = mod_auth::AuthConfig::from_lookup(|k| (k == "JWT_SECRET").then(|| JWT.to_owned())).unwrap();
    let dir = std::env::temp_dir().join(format!("org-roles-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let auth_svc = Arc::new(mod_auth::AuthService::new(
        db.clone(),
        platform.clone(),
        security.clone(),
        trinity_storage::LocalUploadsStore::new(&dir),
        cfg,
    ));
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
    let auth_ctx = Arc::new(mod_auth::AuthCtx {
        auth: auth_svc,
        db: db.clone(),
        ip,
        authn,
    });
    let contacts_ctx = Arc::new(mod_contacts::routes::Ctx {
        db: db.clone(),
        cache: mod_contacts::list::CountCache::new(),
        hooks: Arc::new(mod_contacts::routes::NoHooks),
    });
    let (users, _) = mod_users::api_router(deps.clone()).into_parts();
    let (auth, _) = mod_auth::api_router(deps.clone()).into_parts();
    let (contacts, _) = mod_contacts::routes::api_router(deps).into_parts();
    // Mỗi router có fallback 404 riêng nên không `merge` được: test chọn router theo đường dẫn.
    let users = users.with_state(users_ctx);
    let auth = auth.with_state(auth_ctx);
    let contacts = contacts.with_state(contacts_ctx);
    App {
        _t: t,
        db,
        users,
        auth,
        contacts,
        a: ra.company,
        b: rb.company,
        owner_a: ra.admin_user_id,
        owner_b: rb.admin_user_id,
    }
}

fn token(user: i32, org: CompanyRef) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    jwt::sign(
        &Claims::access(
            i64::from(user),
            &format!("u{user}@org.test"),
            None,
            Some(i64::from(org.id())),
            now,
        ),
        JWT,
    )
    .unwrap()
}

async fn call(
    app: &App,
    method: Method,
    path: &str,
    who: Option<(i32, CompanyRef)>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(path);
    if let Some((u, c)) = who {
        b = b.header("authorization", format!("Bearer {}", token(u, c)));
    }
    let req = match body {
        Some(v) => b
            .header("content-type", "application/json")
            .body(Body::from(v.to_string()))
            .unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let router = if path.starts_with("/api/v1/contacts") {
        &app.contacts
    } else if path.starts_with("/api/v1/org/members")
        || path.starts_with("/api/v1/org/transfer-owner")
        || path.starts_with("/api/v1/users")
        || path.starts_with("/api/v1/members")
    {
        &app.users
    } else {
        &app.auth
    };
    let resp = router.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let raw = axum::body::to_bytes(resp.into_body(), 16 << 20).await.unwrap();
    (status, serde_json::from_slice(&raw).unwrap_or(Value::Null))
}

/// Thêm một người vào tổ chức `c` với vai trò `role` (tạo trên kết nối tổ chức: trigger thêm tư cách thành viên).
async fn add_user(app: &App, c: CompanyRef, email: &str, role: &str) -> i32 {
    let id: i32 = tscalar(
        &app.db,
        c,
        &format!("INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ('{email}', '', '{email}', now()) RETURNING id"),
    )
    .await;
    tsql(
        &app.db,
        c,
        &format!("UPDATE org_members SET role = '{role}' WHERE org_id = trinity_org_id() AND user_id = {id}"),
    )
    .await;
    id
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn member_bi_chan_route_admin_admin_bi_chan_route_owner_member_lam_nghiep_vu() {
    let app = app().await;
    let a = app.a;
    let src: i32 = tscalar(
        &app.db,
        a,
        "SELECT id FROM setting_options WHERE group_key = 'contact_source' ORDER BY id LIMIT 1",
    )
    .await;
    let admin = add_user(&app, a, "admin@org.test", "admin").await;
    let member = add_user(&app, a, "member@org.test", "member").await;
    let m = Some((member, a));
    // Nghiệp vụ: member tạo, xem, sửa, xoá khách — kể cả khách người khác tạo.
    let (s, c) = call(
        &app,
        Method::POST,
        "/api/v1/contacts",
        m,
        Some(json!({ "full_name": "Khách 1", "phone": "0901234567", "source_id": src })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{c}");
    let cid = c["contact"]["id"].as_i64().unwrap();
    let (s, c2) = call(
        &app,
        Method::POST,
        "/api/v1/contacts",
        Some((admin, a)),
        Some(json!({ "full_name": "Khách của admin", "phone": "0907654321", "source_id": src })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{c2}");
    let (s, got) = call(
        &app,
        Method::GET,
        &format!("/api/v1/contacts/{}", c2["contact"]["id"]),
        m,
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(got["phone"], "0907654321", "người dùng thấy SĐT đầy đủ");
    assert_eq!(
        call(
            &app,
            Method::PATCH,
            &format!("/api/v1/contacts/{}", c2["contact"]["id"]),
            m,
            Some(json!({ "full_name": "Đổi tên" }))
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        call(&app, Method::DELETE, &format!("/api/v1/contacts/{cid}"), m, None)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        call(&app, Method::GET, "/api/v1/org/members", m, None).await.0,
        StatusCode::OK
    );
    assert_eq!(call(&app, Method::GET, "/api/v1/org", m, None).await.0, StatusCode::OK);
    assert_eq!(
        call(&app, Method::GET, "/api/v1/users", m, None).await.0,
        StatusCode::OK
    );
    // Nhóm route chỉ Admin: member nhận 403.
    let admin_only: Vec<(Method, String, Option<Value>)> = vec![
        (Method::GET, "/api/v1/org/invitations".into(), None),
        (
            Method::POST,
            "/api/v1/org/invitations".into(),
            Some(json!({ "emails": ["x@org.test"] })),
        ),
        (Method::DELETE, "/api/v1/org/invitations/1".into(), None),
        (Method::POST, "/api/v1/org/invitations/1/resend".into(), None),
        (Method::PATCH, "/api/v1/org".into(), Some(json!({ "name": "Tên mới" }))),
        (
            Method::PATCH,
            format!("/api/v1/org/members/{admin}"),
            Some(json!({ "role": "member" })),
        ),
        (
            Method::DELETE,
            format!("/api/v1/org/members/{admin}"),
            Some(json!({ "reassign_to": member })),
        ),
        (
            Method::POST,
            "/api/v1/auth/invitations".into(),
            Some(json!({ "email": "y@org.test" })),
        ),
        (
            Method::POST,
            "/api/v1/users".into(),
            Some(json!({ "email": "z@org.test", "full_name": "Z", "password": "12345678" })),
        ),
        (Method::GET, "/api/v1/users/export".into(), None),
        (Method::GET, "/api/v1/contacts/export".into(), None),
        (
            Method::PATCH,
            format!("/api/v1/users/{admin}"),
            Some(json!({ "status": "locked" })),
        ),
    ];
    for (method, path, body) in &admin_only {
        let (s, b) = call(&app, method.clone(), path, m, body.clone()).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "member {method} {path}: {b}");
    }
    // Nhóm route chỉ Owner: admin nhận 403, owner qua.
    let (s, _) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        Some((admin, a)),
        Some(json!({ "user_id": admin })),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = call(
        &app,
        Method::DELETE,
        "/api/v1/org",
        Some((admin, a)),
        Some(json!({ "confirm_name": "A" })),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Admin làm được việc quản trị.
    let (s, b) = call(
        &app,
        Method::PATCH,
        "/api/v1/org",
        Some((admin, a)),
        Some(json!({ "name": "A mới" })),
    )
    .await;
    assert_eq!((s, b["name"].clone()), (StatusCode::OK, json!("A mới")));
    let (s, b) = call(
        &app,
        Method::POST,
        "/api/v1/org/invitations",
        Some((admin, a)),
        Some(json!({ "emails": "p@org.test, q@org.test", "role": "member" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    assert_eq!(b["invited"].as_array().unwrap().len(), 2);
    assert_eq!(
        call(&app, Method::GET, "/api/v1/contacts/export", Some((admin, a)), None)
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn doi_vai_tro_chuyen_chu_roi_to_chuc_va_xoa_kem_chuyen_du_lieu() {
    let app = app().await;
    let a = app.a;
    let src: i32 = tscalar(
        &app.db,
        a,
        "SELECT id FROM setting_options WHERE group_key = 'contact_source' ORDER BY id LIMIT 1",
    )
    .await;
    let owner = Some((app.owner_a, a));
    let x = add_user(&app, a, "x@org.test", "member").await;
    let y = add_user(&app, a, "y@org.test", "member").await;
    // Đổi vai trò; không đụng được Chủ sở hữu.
    let (s, b) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/org/members/{x}"),
        owner,
        Some(json!({ "role": "admin" })),
    )
    .await;
    assert_eq!((s, b["role"].clone()), (StatusCode::OK, json!("admin")), "{b}");
    let (s, _) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/org/members/{}", app.owner_a),
        Some((x, a)),
        Some(json!({ "role": "member" })),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = call(
        &app,
        Method::DELETE,
        &format!("/api/v1/org/members/{}", app.owner_a),
        Some((x, a)),
        Some(json!({ "reassign_to": y })),
    )
    .await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/org/members/{x}"),
        owner,
        Some(json!({ "role": "owner" })),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "owner chỉ có qua chuyển quyền chủ");
    // Chủ không rời được; member rời được và mất quyền ngay.
    assert_eq!(
        call(&app, Method::POST, "/api/v1/org/members/leave", owner, None)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    // Chuyển quyền chủ cho x: x thành owner, chủ cũ thành admin.
    let (s, b) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        owner,
        Some(json!({ "user_id": x })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    let role = |u: i32| format!("SELECT role FROM org_members WHERE org_id = trinity_org_id() AND user_id = {u}");
    assert_eq!(tscalar::<String>(&app.db, a, &role(x)).await, "owner");
    assert_eq!(tscalar::<String>(&app.db, a, &role(app.owner_a)).await, "admin");
    // Chuyển lại.
    let (s, _) = call(
        &app,
        Method::POST,
        "/api/v1/org/transfer-owner",
        Some((x, a)),
        Some(json!({ "user_id": app.owner_a })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(tscalar::<String>(&app.db, a, &role(app.owner_a)).await, "owner");
    // Xoá y kèm chuyển dữ liệu: khách của y sang x; y mất quyền ngay ở request kế tiếp.
    let (s, c) = call(
        &app,
        Method::POST,
        "/api/v1/contacts",
        Some((y, a)),
        Some(json!({ "full_name": "Khách của y", "phone": "0911222333", "source_id": src })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED);
    tsql(
        &app.db,
        a,
        &format!(
            "UPDATE contacts SET assigned_to = {y} WHERE id = {}",
            c["contact"]["id"]
        ),
    )
    .await;
    let (s, b) = call(
        &app,
        Method::DELETE,
        &format!("/api/v1/org/members/{y}"),
        owner,
        Some(json!({})),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "bắt buộc chọn người nhận dữ liệu: {b}");
    let (s, b) = call(
        &app,
        Method::DELETE,
        &format!("/api/v1/org/members/{y}"),
        owner,
        Some(json!({ "reassign_to": x })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(
        tscalar::<i32>(
            &app.db,
            a,
            &format!("SELECT assigned_to FROM contacts WHERE id = {}", c["contact"]["id"])
        )
        .await,
        x
    );
    // Phiên của y bị đá ngay (blacklist), và kể cả token mới cũng bị chặn vì không còn là thành viên.
    let (s, _) = call(&app, Method::GET, "/api/v1/contacts", Some((y, a)), None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    // Danh sách thành viên không còn y; tên y vẫn đọc được trên bản ghi cũ (tài khoản còn).
    let (_, l) = call(&app, Method::GET, "/api/v1/org/members", owner, None).await;
    assert!(!l["members"].as_array().unwrap().iter().any(|m| m["id"] == json!(y)));
    assert_eq!(
        tscalar::<i64>(&app.db, a, &format!("SELECT count(*) FROM users WHERE id = {y}")).await,
        1
    );
    // x (admin) rời tổ chức.
    tsql(
        &app.db,
        a,
        &format!("UPDATE org_members SET role = 'member' WHERE user_id = {x} AND org_id = trinity_org_id()"),
    )
    .await;
    let (s, b) = call(&app, Method::POST, "/api/v1/org/members/leave", Some((x, a)), None).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(
        call(&app, Method::GET, "/api/v1/org", Some((x, a)), None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn quan_tri_to_chuc_a_khong_dung_duoc_thanh_vien_to_chuc_b() {
    let app = app().await;
    let (a, b) = (app.a, app.b);
    let mb = add_user(&app, b, "mb@org.test", "member").await;
    let owner_a = Some((app.owner_a, a));
    // Người của B không phải thành viên A: mọi thao tác từ A ⇒ 404, B không đổi.
    let (s, _) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/org/members/{mb}"),
        owner_a,
        Some(json!({ "role": "admin" })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(
        &app,
        Method::DELETE,
        &format!("/api/v1/org/members/{mb}"),
        owner_a,
        Some(json!({ "reassign_to": app.owner_a })),
    )
    .await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(
        call(&app, Method::GET, &format!("/api/v1/users/{mb}"), owner_a, None)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (_, l) = call(&app, Method::GET, "/api/v1/org/members", owner_a, None).await;
    assert!(!l["members"].as_array().unwrap().iter().any(|m| m["id"] == json!(mb)));
    assert_eq!(
        tscalar::<String>(
            &app.db,
            b,
            &format!("SELECT role FROM org_members WHERE org_id = trinity_org_id() AND user_id = {mb}")
        )
        .await,
        "member"
    );
    // Token của chủ B dùng ở tổ chức A (không là thành viên A) ⇒ 401.
    let (s, _) = call(&app, Method::GET, "/api/v1/org", Some((app.owner_b, a)), None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

/// Đặt mật khẩu cho người dùng thử để đi qua `POST /auth/login`.
async fn set_password(app: &App, c: CompanyRef, id: i32, pw: &str) {
    let hash = trinity_auth::password::hash(pw.to_owned()).await.unwrap();
    tsql(
        &app.db,
        c,
        &format!("UPDATE users SET password_hash = '{hash}' WHERE id = {id}"),
    )
    .await;
}

async fn login(app: &App, email: &str, pw: &str) -> (StatusCode, Value) {
    call(
        app,
        Method::POST,
        "/api/v1/auth/login",
        None,
        Some(json!({ "email": email, "password": pw })),
    )
    .await
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn khoa_mo_khoa_roi_dang_nhap_va_xoa_moi_lai_nhan_loi_moi() {
    let app = app().await;
    let a = app.a;
    let owner = Some((app.owner_a, a));
    let x = add_user(&app, a, "khoa@org.test", "member").await;
    set_password(&app, a, x, "Matkhau@123").await;
    assert_eq!(login(&app, "khoa@org.test", "Matkhau@123").await.0, StatusCode::OK);
    // Khoá trong tổ chức: không đăng nhập được vào tổ chức, token cũ bị chặn.
    let (s, b) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/org/members/{x}"),
        owner,
        Some(json!({ "status": "locked" })),
    )
    .await;
    assert_eq!((s, b["status"].clone()), (StatusCode::OK, json!("locked")), "{b}");
    // Không còn công ty hoạt động nào: đăng nhập đúng vào trạng thái «chưa có công ty» (#705), kèm tên công ty đang khoá,
    // không có phiên của tổ chức.
    let (s, b) = login(&app, "khoa@org.test", "Matkhau@123").await;
    assert_eq!((s, b["no_org"].clone()), (StatusCode::OK, json!(true)), "{b}");
    assert!(b["locked_org"].is_string() && b["org"].is_null(), "{b}");
    assert_eq!(
        call(&app, Method::GET, "/api/v1/org", Some((x, a)), None).await.0,
        StatusCode::UNAUTHORIZED
    );
    // Mở khoá: đăng nhập lại được, token mới dùng được.
    let (s, b) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/org/members/{x}"),
        owner,
        Some(json!({ "status": "active" })),
    )
    .await;
    assert_eq!((s, b["status"].clone()), (StatusCode::OK, json!("active")), "{b}");
    let (s, b) = login(&app, "khoa@org.test", "Matkhau@123").await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(b["org"]["role"], "member");
    // Xoá khỏi tổ chức rồi mời lại: nhận lời mời (tài khoản đã có, đúng mật khẩu) ⇒ vào lại tổ chức.
    let (s, _) = call(
        &app,
        Method::DELETE,
        &format!("/api/v1/org/members/{x}"),
        owner,
        Some(json!({ "reassign_to": app.owner_a })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    // Bị xoá khỏi tổ chức duy nhất: «chưa có công ty», không còn công ty đang khoá.
    let (s, b) = login(&app, "khoa@org.test", "Matkhau@123").await;
    assert_eq!((s, b["no_org"].clone()), (StatusCode::OK, json!(true)), "{b}");
    assert!(b["locked_org"].is_null() && b["org"].is_null(), "{b}");
    let (s, inv) = call(
        &app,
        Method::POST,
        "/api/v1/org/invitations",
        owner,
        Some(json!({ "emails": ["khoa@org.test"], "role": "admin" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{inv}");
    let token = inv["invited"][0]["token"].as_str().unwrap().to_owned();
    let (s, acc) = call(
        &app,
        Method::POST,
        "/api/v1/auth/invitations/accept",
        None,
        Some(json!({ "token": token, "full_name": "Khoá", "password": "Matkhau@123" })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{acc}");
    assert_eq!(acc["org"]["role"], "admin");
    let (s, b) = login(&app, "khoa@org.test", "Matkhau@123").await;
    assert_eq!((s, b["org"]["role"].clone()), (StatusCode::OK, json!("admin")), "{b}");
    let (_, l) = call(&app, Method::GET, "/api/v1/org/members", owner, None).await;
    assert!(
        l["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == json!(x) && m["status"] == "active")
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn quan_tri_khong_sua_ho_so_tai_khoan_dung_chung_to_chuc_khac() {
    let app = app().await;
    let (a, b) = (app.a, app.b);
    let shared = add_user(&app, a, "chung@org.test", "member").await;
    // Cùng tài khoản là thành viên tổ chức B.
    tsql(
        &app.db,
        b,
        &format!("INSERT INTO org_members (org_id, user_id, role) VALUES (trinity_org_id(), {shared}, 'member')"),
    )
    .await;
    let owner_b = Some((app.owner_b, b));
    let (s, body) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/users/{shared}"),
        owner_b,
        Some(json!({ "full_name": "Đổi tên" })),
    )
    .await;
    assert_eq!(s, StatusCode::CONFLICT, "{body}");
    // Nhóm/trạng thái là của tư cách thành viên: vẫn sửa được.
    let (s, body) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/users/{shared}"),
        owner_b,
        Some(json!({ "status": "locked" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    // Người chỉ thuộc tổ chức A: quản trị A sửa được tên.
    let only = add_user(&app, a, "rieng@org.test", "member").await;
    let (s, body) = call(
        &app,
        Method::PATCH,
        &format!("/api/v1/users/{only}"),
        Some((app.owner_a, a)),
        Some(json!({ "full_name": "Tên mới" })),
    )
    .await;
    assert_eq!(
        (s, body["full_name"].clone()),
        (StatusCode::OK, json!("Tên mới")),
        "{body}"
    );
}
