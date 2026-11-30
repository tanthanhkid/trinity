//! Tổ chức và lời mời (mô hình Claude Team, PR C) trên Postgres THẬT: mỗi ca tạo một DB trống riêng (bảng chung, đủ migration,
//! hai tổ chức A và B) rồi xoá.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/trinity_m02 cargo test -p mod-auth --test invitations -- --ignored --test-threads=1`

use std::sync::Arc;

use mod_auth::{Actor, AuthConfig, AuthService, INVITATION_GONE_MESSAGE, InviteProof, LoginOptions};
use serde_json::Value;
use sqlx::AssertSqlSafe;
use trinity_auth::jwt;
use trinity_auth::{OrgRole, Security};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_db::{CompanyRef, Db};
use trinity_kernel::error::Message;
use trinity_mail::MemoryMailer;
use trinity_storage::LocalUploadsStore;

const SECRET: &str = "m02-test-secret";

struct Env {
    _t: TestDatabase,
    db: Db,
    platform: Platform,
    svc: AuthService,
    a: CompanyRef,
    b: CompanyRef,
    owner_a: i32,
    owner_b: i32,
    email_a: String,
    email_b: String,
    ip: std::sync::atomic::AtomicU32,
    mail: MemoryMailer,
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

async fn setup_env(signup: bool) -> Env {
    // Giới hạn gói mặc định TẮT (bản tự cài); ca này kiểm trần công ty của gói khi BẬT.
    trinity_db::plans::set_limits_enabled(true);
    let t = TestDatabase::new("m02").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let stamp = std::process::id();
    let (email_a, email_b) = (
        format!("chu-a-{stamp}@example.com"),
        format!("chu-b-{stamp}@example.com"),
    );
    let prov = |name: &str, email: &str, pw: &str, who: &str| ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email.to_owned(),
        admin_password: pw.to_owned(),
        admin_name: who.to_owned(),
    };
    let ra = provision_company(&db, &platform, &prov("Công ty A", &email_a, "password-a-123", "Chủ A"))
        .await
        .unwrap();
    let rb = provision_company(&db, &platform, &prov("Công ty B", &email_b, "password-b-123", "Chủ B"))
        .await
        .unwrap();
    let security = Security::new(db.clone(), platform.clone(), false);
    let cfg = AuthConfig::from_lookup(|k| match k {
        "JWT_SECRET" => Some(SECRET.to_owned()),
        "SIGNUP_ENABLED" => Some(if signup { "true" } else { "false" }.to_owned()),
        _ => None,
    })
    .unwrap();
    let dir = std::env::temp_dir().join(format!("m02-uploads-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mail = MemoryMailer::default();
    let svc = AuthService::new(
        db.clone(),
        platform.clone(),
        security,
        LocalUploadsStore::new(&dir),
        cfg,
    )
    .with_login_options(LoginOptions {
        mailer: Some(Arc::new(mail.clone())),
        public_url: Some("https://crm.example.test".to_owned()),
        ..LoginOptions::default()
    });
    Env {
        _t: t,
        db,
        platform,
        svc,
        a: ra.company,
        b: rb.company,
        owner_a: ra.admin_user_id,
        owner_b: rb.admin_user_id,
        email_a,
        email_b,
        ip: std::sync::atomic::AtomicU32::new(1),
        mail,
    }
}

impl Env {
    /// Mỗi lần một IP khác để bộ giới hạn tốc độ không chặn các ca không liên quan.
    fn ip(&self) -> String {
        let n = self.ip.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        format!("10.1.{}.{}", n / 250, n % 250 + 1)
    }

    fn owner(&self, company: CompanyRef) -> Actor {
        Actor {
            user_id: if company == self.a { self.owner_a } else { self.owner_b },
            company,
            role: OrgRole::Owner,
        }
    }

    /// Mời một email, trả token.
    async fn invite(&self, actor: &Actor, email: &str, role: OrgRole) -> String {
        let r = self
            .svc
            .create_invitations(actor, &[email.to_owned()], role)
            .await
            .unwrap();
        assert_eq!(r["errors"], serde_json::json!([]), "{r}");
        r["invited"][0]["token"].as_str().unwrap().to_owned()
    }

    async fn accept(&self, token: &str, proof: InviteProof<'_>, name: &str) -> Result<Value, mod_auth::AuthFail> {
        let ip = self.ip();
        self.svc
            .accept_invitation_with(token, name, proof, Some(&ip), true)
            .await
    }

    async fn role_in(&self, c: CompanyRef, user: i32) -> Option<String> {
        let mut conn = self.db.tenant(c).await.unwrap().acquire().await.unwrap();
        sqlx::query_scalar(
            "SELECT role FROM org_members WHERE org_id = trinity_org_id() AND user_id = $1 AND removed_at IS NULL",
        )
        .bind(user)
        .fetch_optional(&mut *conn)
        .await
        .unwrap()
    }
}

/// Thư gửi ở tác vụ nền: chờ tới khi có `n` thư.
async fn wait_mails(mail: &MemoryMailer, n: usize) -> Vec<trinity_mail::OutgoingMail> {
    let mut got = Vec::new();
    for _ in 0..200 {
        got.extend(mail.take());
        if got.len() >= n {
            return got;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("chỉ có {} thư, cần {n}", got.len());
}

/// Mã 6 số trong thư xác nhận (tiêu đề `Mã xác nhận Trinity: 123456`).
async fn wait_code(mail: &MemoryMailer) -> String {
    for _ in 0..200 {
        if let Some(m) = mail.take().into_iter().find(|m| m.subject.starts_with("Mã xác nhận")) {
            return m.subject.rsplit(' ').next().unwrap().to_owned();
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("không có thư mã");
}

fn err_msg(e: &mod_auth::AuthFail) -> (u16, String) {
    let b = e.error().body();
    let msg = match b.message {
        Message::One(s) => s,
        Message::Many(v) => v.join("; "),
    };
    (e.error().status(), msg)
}

fn org_of(token_response: &Value) -> i64 {
    let claims = jwt::verify(token_response["access_token"].as_str().unwrap(), SECRET).unwrap();
    claims.company_id()
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn moi_nhieu_email_gui_thu_va_xem_truoc() {
    let e = setup_env(true).await;
    let owner = e.owner(e.a);
    let r = e
        .svc
        .create_invitations(
            &owner,
            &[
                "x@example.com".into(),
                " X@Example.com ".into(),
                "khong-hop-le".into(),
                "y@example.com".into(),
                e.email_a.clone(),
            ],
            OrgRole::Member,
        )
        .await
        .unwrap();
    let invited = r["invited"].as_array().unwrap();
    assert_eq!(invited.len(), 2, "{r}");
    let errors: Vec<&str> = r["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["email"].as_str().unwrap())
        .collect();
    assert_eq!(errors, ["khong-hop-le", e.email_a.as_str()], "{r}");
    assert!(invited.iter().all(|i| i["email_sent"] == true && i["role"] == "member"));
    let mails = wait_mails(&e.mail, 2).await;
    let token = invited[0]["token"].as_str().unwrap();
    let m = mails.iter().find(|m| m.to == "x@example.com").unwrap();
    assert!(m.subject.contains("Chủ A mời bạn tham gia Công ty A"), "{}", m.subject);
    assert!(m.text.contains(&format!("https://crm.example.test/invite/{token}")));
    let p = e.svc.invite_preview(token).await.unwrap();
    assert_eq!(p["org"]["name"], "Công ty A");
    assert_eq!(p["inviter_name"], "Chủ A");
    assert_eq!(p["role"], "member");
    assert_eq!(p["has_account"], false);
    assert!(p["email_masked"].as_str().unwrap().contains("***"));
    // Danh sách: hai lời mời đang chờ.
    let l = e.svc.list_invitations(e.a, true, None).await.unwrap();
    assert_eq!(l["data"].as_array().unwrap().len(), 2);
    assert!(
        l["data"]
            .as_array()
            .unwrap()
            .iter()
            .all(|i| i["status"] == "pending" && i["invited_by_name"] == "Chủ A")
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn nhan_bang_ma_email_tao_tai_khoan_moi() {
    let e = setup_env(true).await;
    let token = e.invite(&e.owner(e.a), "moi@example.com", OrgRole::Admin).await;
    e.mail.take();
    let ip = e.ip();
    e.svc.invitation_send_code(&token, Some(&ip), true, None).await.unwrap();
    let code = wait_code(&e.mail).await;
    // Mã sai không tạo tài khoản.
    let bad = e
        .accept(&token, InviteProof::Code("000000"), "Người Mới")
        .await
        .unwrap_err();
    assert_eq!(bad.error().status(), 400);
    let out = e.accept(&token, InviteProof::Code(&code), "Người Mới").await.unwrap();
    assert_eq!(org_of(&out), i64::from(e.a.id()));
    assert_eq!(out["org"]["role"], "admin");
    assert_eq!(out["isAdmin"], true);
    let uid = out["user"]["id"].as_i64().unwrap() as i32;
    assert_eq!(e.role_in(e.a, uid).await.as_deref(), Some("admin"));
    // Dùng một lần.
    let again = e
        .accept(&token, InviteProof::Code(&code), "Người Mới")
        .await
        .unwrap_err();
    assert_eq!(err_msg(&again), (410, INVITATION_GONE_MESSAGE.to_owned()));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn nguoi_cua_to_chuc_khac_nhan_loi_moi_thanh_thanh_vien_hai_noi_va_chuyen_to_chuc() {
    let e = setup_env(true).await;
    // Chủ B được mời vào A với vai trò Member, đang đăng nhập bằng tài khoản của mình.
    let token = e
        .invite(&e.owner(e.a), &e.email_b.to_uppercase(), OrgRole::Member)
        .await;
    let p = e.svc.invite_preview(&token).await.unwrap();
    assert_eq!(p["has_account"], true);
    let out = e.accept(&token, InviteProof::User(e.owner_b), "").await.unwrap();
    assert_eq!(org_of(&out), i64::from(e.a.id()), "token mới ký cho tổ chức A");
    assert_eq!(out["org"]["role"], "member");
    let orgs: Vec<i64> = out["orgs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_i64().unwrap())
        .collect();
    assert!(
        orgs.contains(&i64::from(e.a.id())) && orgs.contains(&i64::from(e.b.id())),
        "{orgs:?}"
    );
    assert_eq!(e.role_in(e.a, e.owner_b).await.as_deref(), Some("member"));
    assert_eq!(
        e.role_in(e.b, e.owner_b).await.as_deref(),
        Some("owner"),
        "vai trò ở B không đổi"
    );
    // Chuyển qua lại; tổ chức không là thành viên ⇒ 404.
    let back = e.svc.switch_org(e.owner_b, i64::from(e.b.id()), None).await.unwrap();
    assert_eq!(org_of(&back), i64::from(e.b.id()));
    assert_eq!(back["org"]["role"], "owner");
    let to_a = e.svc.switch_org(e.owner_b, i64::from(e.a.id()), None).await.unwrap();
    assert_eq!(org_of(&to_a), i64::from(e.a.id()));
    let nope = e
        .svc
        .switch_org(e.owner_a, i64::from(e.b.id()), None)
        .await
        .unwrap_err();
    assert_eq!(nope.error().status(), 404);
    let mine = e.svc.my_orgs(e.b, e.owner_b).await.unwrap();
    assert_eq!(mine["data"].as_array().unwrap().len(), 2);
    // Gói Free chỉ được một công ty (docs/goi-dich-vu.md): chặn rõ ràng, rồi nâng lên Pro mới tạo được.
    let limited = e.svc.create_my_org(e.owner_a, "Chi nhánh 2", None).await.unwrap_err();
    assert_eq!(limited.error().status(), 403);
    {
        let mut pc = e.db.platform().acquire().await.unwrap();
        let email: String = sqlx::query_scalar("SELECT lower(email) FROM users WHERE id = $1")
            .bind(e.owner_a)
            .fetch_one(&mut *pc)
            .await
            .unwrap();
        trinity_db::plans::set_plan(&mut pc, &email, trinity_db::plans::Plan::Pro, true, "test")
            .await
            .unwrap();
    }
    // Tạo tổ chức thứ ba: tôi là chủ, token mới ký cho nó.
    let c = e.svc.create_my_org(e.owner_a, "Chi nhánh 2", None).await.unwrap();
    let cid = org_of(&c);
    assert!(cid > i64::from(e.b.id()));
    assert_eq!(c["org"]["role"], "owner");
    assert_eq!(c["org"]["name"], "Chi nhánh 2");
    let c_ref = CompanyRef::new(cid).unwrap();
    assert_eq!(tscalar::<i64>(&e.db, c_ref, "SELECT count(*) FROM contacts").await, 0);
    assert!(e.svc.create_my_org(e.owner_a, "x", None).await.is_err(), "tên quá ngắn");
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn email_khac_khong_nhan_duoc_loi_moi() {
    let e = setup_env(true).await;
    let token = e.invite(&e.owner(e.a), "ai-do@example.com", OrgRole::Admin).await;
    let r = e.accept(&token, InviteProof::User(e.owner_b), "").await.unwrap_err();
    assert_eq!(r.error().status(), 403);
    assert!(err_msg(&r).1.contains("Lời mời này dành cho"));
    assert_eq!(e.role_in(e.a, e.owner_b).await, None, "không vào được tổ chức A");
    // Lời mời vẫn còn dùng được cho đúng người.
    assert!(e.svc.invite_preview(&token).await.is_ok());
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn gui_lai_huy_het_han_lam_link_chet() {
    let e = setup_env(true).await;
    let owner = e.owner(e.a);
    let r = e
        .svc
        .create_invitations(&owner, &["g@example.com".into()], OrgRole::Member)
        .await
        .unwrap();
    let id = r["invited"][0]["id"].as_i64().unwrap() as i32;
    let old = r["invited"][0]["token"].as_str().unwrap().to_owned();
    // Gửi lại: token mới, link cũ chết, thư gửi lại.
    e.mail.take();
    let re = e.svc.resend_invitation(&owner, id).await.unwrap();
    let new = re["token"].as_str().unwrap().to_owned();
    assert_ne!(old, new);
    assert_eq!(re["email_sent"], true);
    assert_eq!(err_msg(&e.svc.invite_preview(&old).await.unwrap_err()).0, 410);
    assert!(e.svc.invite_preview(&new).await.is_ok());
    wait_mails(&e.mail, 1).await;
    // Hết hạn ⇒ 410; trạng thái "expired".
    tsql(
        &e.db,
        e.a,
        &format!("UPDATE org_invitations SET expires_at = now() - interval '1 minute' WHERE id = {id}"),
    )
    .await;
    assert_eq!(err_msg(&e.svc.invite_preview(&new).await.unwrap_err()).0, 410);
    let l = e.svc.list_invitations(e.a, false, None).await.unwrap();
    assert_eq!(l["data"][0]["status"], "expired");
    assert_eq!(
        e.svc.resend_invitation(&owner, id).await.unwrap_err().error().status(),
        409
    );
    // Huỷ lời mời còn hạn ⇒ link chết.
    let t2 = e.invite(&owner, "h@example.com", OrgRole::Member).await;
    let id2: i32 = tscalar(
        &e.db,
        e.a,
        "SELECT id FROM org_invitations WHERE email = 'h@example.com'",
    )
    .await;
    e.svc.revoke_invitation(e.a, id2).await.unwrap();
    assert_eq!(
        err_msg(&e.accept(&t2, InviteProof::Code("123456"), "H").await.unwrap_err()).0,
        410
    );
    // Người mời bị hạ xuống Member ⇒ lời mời của họ không nhận được nữa.
    let t3 = e.invite(&e.owner(e.b), "k@example.com", OrgRole::Member).await;
    tsql(
        &e.db,
        e.b,
        &format!(
            "UPDATE org_members SET role = 'member' WHERE user_id = {} AND org_id = trinity_org_id()",
            e.owner_b
        ),
    )
    .await;
    // (Owner hạ vai trò chỉ có trong test; trong ứng dụng phải chuyển quyền chủ trước.)
    assert_eq!(err_msg(&e.svc.invite_preview(&t3).await.unwrap_err()).0, 410);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn quan_tri_to_chuc_a_khong_dung_duoc_loi_moi_cua_to_chuc_b() {
    let e = setup_env(true).await;
    e.invite(&e.owner(e.b), "b-moi@example.com", OrgRole::Member).await;
    let id_b: i32 = tscalar(
        &e.db,
        e.b,
        "SELECT id FROM org_invitations WHERE email = 'b-moi@example.com'",
    )
    .await;
    let a_owner = e.owner(e.a);
    assert_eq!(
        e.svc.revoke_invitation(e.a, id_b).await.unwrap_err().error().status(),
        404
    );
    assert_eq!(
        e.svc
            .resend_invitation(&a_owner, id_b)
            .await
            .unwrap_err()
            .error()
            .status(),
        404
    );
    let la = e.svc.list_invitations(e.a, false, None).await.unwrap();
    assert!(la["data"].as_array().unwrap().is_empty(), "A không thấy lời mời của B");
    // Lời mời của B vẫn còn.
    let lb = e.svc.list_invitations(e.b, true, None).await.unwrap();
    assert_eq!(lb["data"].as_array().unwrap().len(), 1);
    let _ = &e.platform;
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn han_muc_goi_giu_cho_theo_loi_moi_cho() {
    let e = setup_env(true).await;
    // Gói Free tối đa 3 người: chủ + 2 lời mời đầy chỗ, lời mời thứ 3 báo lỗi riêng email đó.
    tsql(
        &e.db,
        e.a,
        "INSERT INTO settings (key, value, updated_at) VALUES ('org_plan', 'free', now())
                      ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value",
    )
    .await;
    let emails: Vec<String> = (0..10).map(|i| format!("cho-{i}@example.com")).collect();
    let r = e
        .svc
        .create_invitations(&e.owner(e.a), &emails, OrgRole::Member)
        .await
        .unwrap();
    assert_eq!(r["invited"].as_array().unwrap().len(), 2, "{r}");
    assert_eq!(r["errors"][0]["email"], "cho-2@example.com");
    assert!(r["errors"][0]["error"].as_str().unwrap().contains("tối đa 3 người"));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn sua_va_xoa_to_chuc() {
    let e = setup_env(true).await;
    let r = e
        .svc
        .update_org(
            e.a,
            e.owner_a,
            &mod_auth::org::OrgPatch {
                name: Some("Công ty A mới".into()),
                logo_url: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(r["name"], "Công ty A mới");
    assert_eq!(
        tscalar::<String>(&e.db, e.a, "SELECT value FROM settings WHERE key = 'company_name'").await,
        "Công ty A mới"
    );
    // Sai tên xác nhận ⇒ 400; đúng ⇒ tổ chức ngừng hoạt động, token của tổ chức hết dùng.
    assert_eq!(
        e.svc
            .delete_org(e.a, e.owner_a, "sai")
            .await
            .unwrap_err()
            .error()
            .status(),
        400
    );
    let d = e.svc.delete_org(e.a, e.owner_a, "Công ty A mới").await.unwrap();
    assert_eq!(d["orgs"].as_array().unwrap().len(), 0);
    assert!(e.platform.active_company(i64::from(e.a.id())).await.unwrap().is_none());
    assert!(e.platform.active_company(i64::from(e.b.id())).await.unwrap().is_some());
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn dang_ky_to_chuc_moi() {
    let e = setup_env(true).await;
    let ip = e.ip();
    let email = format!("moi-{}@example.com", std::process::id());
    let out = e
        .svc
        .register("Công ty Mới", &email, "mat-khau-dk-123", "Chủ Mới", Some(&ip), true)
        .await
        .unwrap();
    assert!(out["access_token"].is_string());
    let cid = out["company"]["id"].as_i64().unwrap();
    assert!(cid > i64::from(e.b.id()), "tổ chức mới có số kế tiếp");
    assert_eq!(out["company"]["name"], "Công ty Mới");
    assert_eq!(out["user"]["email"], email.as_str());
    assert_eq!(
        (out["isAdmin"].clone(), out["isOwner"].clone()),
        (Value::Bool(true), Value::Bool(true))
    );
    let c = CompanyRef::new(cid).unwrap();
    assert_eq!(tscalar::<i64>(&e.db, c, "SELECT count(*) FROM users").await, 1);
    assert_eq!(tscalar::<i64>(&e.db, c, "SELECT count(*) FROM contacts").await, 0);
    let ip2 = e.ip();
    let r = e
        .svc
        .register("Khác", &email, "mat-khau-dk-123", "X", Some(&ip2), true)
        .await
        .unwrap_err();
    assert_eq!(err_msg(&r), (409, "Email này đã được dùng — hãy đăng nhập".to_owned()));
    let closed = setup_env(false).await;
    let r = closed
        .svc
        .register("Z", "z@example.com", "mat-khau-dk-123", "Z", Some("10.9.9.9"), true)
        .await
        .unwrap_err();
    assert_eq!(err_msg(&r), (404, "Bản cài đặt này không mở đăng ký".to_owned()));
    let _ = (&e.email_a, &e.email_b);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn gioi_han_toc_do_nhan_loi_moi() {
    let e = setup_env(true).await;
    for _ in 0..10 {
        let r = e
            .svc
            .accept_invitation_with(
                "sai-token",
                "X",
                InviteProof::Password("mat-khau-x-123"),
                Some("10.7.7.7"),
                true,
            )
            .await
            .unwrap_err();
        assert_eq!(r.error().status(), 410);
    }
    let r = e
        .svc
        .accept_invitation_with(
            "sai-token",
            "X",
            InviteProof::Password("mat-khau-x-123"),
            Some("10.7.7.7"),
            true,
        )
        .await
        .unwrap_err();
    assert_eq!(err_msg(&r), (429, "Quá nhiều lần thử, vui lòng thử lại sau".to_owned()));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn xoa_to_chuc_lam_moi_roi_vao_to_chuc_khac_khong_phai_dang_nhap_lai() {
    let e = setup_env(true).await;
    // Chủ B vào A làm Thành viên; phiên đang ở A.
    let token = e.invite(&e.owner(e.a), &e.email_b, OrgRole::Member).await;
    let in_a = e.accept(&token, InviteProof::User(e.owner_b), "").await.unwrap();
    assert_eq!(org_of(&in_a), i64::from(e.a.id()));
    let refresh_a = in_a["refresh_token"].as_str().unwrap().to_owned();
    // Chủ A đăng nhập sẵn một phiên ở A rồi xoá A.
    let owner_a = e.svc.switch_org(e.owner_a, i64::from(e.a.id()), None).await.unwrap();
    let owner_a_refresh = owner_a["refresh_token"].as_str().unwrap().to_owned();
    e.svc.delete_org(e.a, e.owner_a, "Công ty A").await.unwrap();
    // Thành viên còn tổ chức B: làm mới ⇒ vào B, cờ org_switched.
    let r = e.svc.refresh(&refresh_a).await.unwrap();
    assert_eq!(org_of(&r), i64::from(e.b.id()));
    assert_eq!(r["org_switched"], true);
    assert_eq!(r["org"]["role"], "owner");
    // Người không còn tổ chức nào ⇒ vào «chưa có công ty», không bị đăng xuất.
    assert_eq!(e.svc.refresh(&owner_a_refresh).await.unwrap()["no_org"], true);
    // Tổ chức còn sống mà người đó bị xoá khỏi (và không còn tổ chức nào khác) ⇒ «chưa có công ty», không bị đăng xuất.
    let t2 = e.invite(&e.owner(e.b), &e.email_a, OrgRole::Member).await;
    let in_b = e.accept(&t2, InviteProof::User(e.owner_a), "").await.unwrap();
    let refresh_b = in_b["refresh_token"].as_str().unwrap().to_owned();
    e.svc.refresh(&refresh_b).await.unwrap();
    {
        let mut c = e.db.platform().acquire().await.unwrap();
        sqlx::query("UPDATE org_members SET removed_at = now() WHERE user_id = $1 AND org_id = $2")
            .bind(e.owner_a)
            .bind(i64::from(e.b.id()))
            .execute(&mut *c)
            .await
            .unwrap();
    }
    assert_eq!(e.svc.refresh(&refresh_b).await.unwrap()["no_org"], true);
}

impl Env {
    fn authenticator(&self) -> trinity_auth::Authenticator {
        let security = Security::new(self.db.clone(), self.platform.clone(), false);
        trinity_auth::Authenticator::new(security, SECRET, &[])
    }

    async fn login_a(&self, password: &str) -> Result<Value, mod_auth::AuthFail> {
        let ip = self.ip();
        self.svc.login(&self.email_a, password, Some(&ip), true).await
    }

    /// Đăng nhập bằng mật khẩu của chủ B (mỗi lần một IP khác).
    async fn login_b(&self, password: &str) -> Result<Value, mod_auth::AuthFail> {
        let ip = self.ip();
        self.svc.login(&self.email_b, password, Some(&ip), true).await
    }

    /// Chủ sở hữu luôn active (ràng buộc CSDL): hạ về member rồi mới đổi trạng thái, như luồng thật (chuyển quyền chủ trước).
    async fn set_member(&self, c: CompanyRef, user: i32, set: &str) {
        tsql(
            &self.db,
            c,
            &format!(
                "UPDATE org_members SET role = 'member', {set} WHERE org_id = trinity_org_id() AND user_id = {user}"
            ),
        )
        .await;
    }
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn roi_to_chuc_duy_nhat_dang_nhap_vao_man_chua_co_cong_ty() {
    let e = setup_env(false).await;
    assert_eq!(org_of(&e.login_b("password-b-123").await.unwrap()), i64::from(e.b.id()));
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    // Sai mật khẩu: vẫn câu chung, không lộ tình trạng thành viên.
    let bad = e.login_b("sai-mat-khau").await.unwrap_err();
    assert_eq!(err_msg(&bad), (401, "Email hoặc mật khẩu không đúng".to_owned()));
    // Đúng mật khẩu: vào được, trạng thái «chưa có công ty», không nói bị khoá.
    let r = e.login_b("password-b-123").await.unwrap();
    assert_eq!(r["no_org"], true);
    assert_eq!(r["locked_org"], Value::Null);
    assert_eq!(r["orgs"], serde_json::json!([]));
    assert_eq!(r["user"]["email"], e.email_b.as_str());
    let access = r["access_token"].as_str().unwrap();
    let c = jwt::verify(access, SECRET).unwrap();
    assert!(c.is_no_org_access() && c.org_id.is_none() && c.cid.is_none());
    // Token giới hạn: guard công ty từ chối, guard «chưa có công ty» nhận.
    let auth = e.authenticator();
    let bearer = format!("Bearer {access}");
    assert_eq!(
        auth.authenticate(Some(&bearer)).await.unwrap_err(),
        trinity_auth::AuthError::InvalidToken
    );
    assert_eq!(
        auth.authenticate_no_org(Some(&bearer)).await.unwrap().user_id,
        e.owner_b
    );
    // Ngược lại: token công ty thường không dùng được ở cửa «chưa có công ty».
    let normal = e.login_a("password-a-123").await.unwrap();
    let nb = format!("Bearer {}", normal["access_token"].as_str().unwrap());
    assert!(auth.authenticate_no_org(Some(&nb)).await.is_err());
    // Refresh token «chưa có công ty» không dùng làm access, và làm mới ra cặp «chưa có công ty» mới.
    let refresh = r["refresh_token"].as_str().unwrap();
    assert!(
        auth.authenticate_no_org(Some(&format!("Bearer {refresh}")))
            .await
            .is_err()
    );
    let r2 = e.svc.refresh(refresh).await.unwrap();
    assert_eq!(r2["no_org"], true);
    // Email lạ vẫn cùng câu với sai mật khẩu.
    let ip = e.ip();
    let unknown = e.svc.login("la@example.com", "x", Some(&ip), true).await.unwrap_err();
    assert_eq!(err_msg(&unknown), (401, "Email hoặc mật khẩu không đúng".to_owned()));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn chua_co_cong_ty_xem_goi_tao_cong_ty_trong_han_muc_vuot_thi_403() {
    let e = setup_env(false).await;
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let o = e.svc.no_org_overview(e.owner_b).await.unwrap();
    assert_eq!(o["plan"]["plan"], "free");
    assert_eq!(o["can_create"], true);
    assert_eq!(o["companies_left"], 1);
    assert_eq!(o["invitations"], serde_json::json!([]));
    let ip = e.ip();
    let made = e.svc.create_my_org(e.owner_b, "Cửa hàng mới", Some(&ip)).await.unwrap();
    assert!(made.get("no_org").is_none());
    let new_org = org_of(&made);
    assert_ne!(new_org, i64::from(e.b.id()));
    assert_eq!(made["org"]["role"], "owner");
    // Gói Free chỉ được làm chủ 1 công ty: tạo tiếp khi còn làm chủ công ty mới ⇒ 403.
    let again = e
        .svc
        .create_my_org(e.owner_b, "Cửa hàng hai", Some(&ip))
        .await
        .unwrap_err();
    assert_eq!(again.error().status(), 403);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn roi_cong_ty_cuoi_lam_moi_phien_vao_man_chua_co_cong_ty_con_dang_xuat_thi_chet() {
    let e = setup_env(false).await;
    let login = e.login_b("password-b-123").await.unwrap();
    let refresh = login["refresh_token"].as_str().unwrap().to_owned();
    // Một phiên khác của cùng người rồi đăng xuất phiên đó: id phiên bị thu hồi.
    let other = e.login_b("password-b-123").await.unwrap();
    let other_refresh = other["refresh_token"].as_str().unwrap().to_owned();
    e.svc.logout(e.b, e.owner_b, Some(&other_refresh)).await.unwrap();
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let r = e.svc.refresh(&refresh).await.unwrap();
    assert_eq!(r["no_org"], true);
    assert_eq!(r["user"]["id"], e.owner_b);
    assert_eq!(e.svc.refresh(&other_refresh).await.unwrap_err().error().status(), 401);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn chua_co_cong_ty_dang_xuat_thu_hoi_token_va_lam_moi_giu_han_tuyet_doi() {
    let e = setup_env(false).await;
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let r = e.login_b("password-b-123").await.unwrap();
    let refresh = r["refresh_token"].as_str().unwrap().to_owned();
    let exp0 = jwt::verify(&refresh, SECRET).unwrap().exp.unwrap();
    // Làm mới không gia hạn: hạn tuyệt đối 24 giờ từ lần đăng nhập.
    let r2 = e.svc.refresh(&refresh).await.unwrap();
    assert_eq!(
        jwt::verify(r2["refresh_token"].as_str().unwrap(), SECRET)
            .unwrap()
            .exp
            .unwrap(),
        exp0
    );
    // Đăng xuất: token cấp trước đó chết (làm mới và gọi API đều bị chặn); đăng nhập lại thì vào được.
    let access = format!("Bearer {}", r2["access_token"].as_str().unwrap());
    let auth = e.authenticator();
    assert!(auth.authenticate_no_org(Some(&access)).await.is_ok());
    // `tokens_valid_after` so theo giây: token cấp trong cùng giây với lần đăng xuất vẫn hợp lệ (như đổi mật khẩu).
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    e.svc.no_org_logout(e.owner_b).await.unwrap();
    assert!(auth.authenticate_no_org(Some(&access)).await.is_err());
    assert_eq!(e.svc.refresh(&refresh).await.unwrap_err().error().status(), 401);
    assert_eq!(e.login_b("password-b-123").await.unwrap()["no_org"], true);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn bi_khoa_o_cong_ty_moi_thi_khong_nhan_loi_moi_de_mo_khoa() {
    let e = setup_env(false).await;
    // A còn một lời mời đang chờ cho email của B, trong khi B đã bị khoá ở A (dữ liệu có sẵn từ trước).
    e.invite(&e.owner(e.a), &e.email_b, OrgRole::Member).await;
    tsql(
        &e.db,
        e.a,
        &format!(
            "INSERT INTO org_members (org_id, user_id, role, status) VALUES (trinity_org_id(), {}, 'member', 'locked')",
            e.owner_b
        ),
    )
    .await;
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let o = e.svc.no_org_overview(e.owner_b).await.unwrap();
    assert_eq!(
        o["invitations"],
        serde_json::json!([]),
        "không liệt kê lời mời của công ty đang khoá mình"
    );
    assert_eq!(o["locked_org"], "Công ty A");
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn chua_co_cong_ty_nhan_loi_moi_dang_cho() {
    let e = setup_env(false).await;
    e.invite(&e.owner(e.a), &e.email_b.to_uppercase(), OrgRole::Member)
        .await;
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let r = e.login_b("password-b-123").await.unwrap();
    assert_eq!(r["no_org"], true);
    let o = e.svc.no_org_overview(e.owner_b).await.unwrap();
    let invs = o["invitations"].as_array().unwrap();
    assert_eq!(invs.len(), 1);
    assert_eq!(invs[0]["org_name"], "Công ty A");
    let id = i32::try_from(invs[0]["id"].as_i64().unwrap()).unwrap();
    // Lời mời của email khác không nhận được bằng id.
    let ip = e.ip();
    let stranger = e
        .svc
        .accept_pending_invitation(e.owner_a, id, Some(&ip))
        .await
        .unwrap_err();
    assert_eq!(stranger.error().status(), 410);
    let joined = e.svc.accept_pending_invitation(e.owner_b, id, Some(&ip)).await.unwrap();
    assert_eq!(org_of(&joined), i64::from(e.a.id()));
    assert_eq!(joined["org"]["role"], "member");
    // Lời mời đã dùng: hết hiệu lực.
    let used = e
        .svc
        .accept_pending_invitation(e.owner_b, id, Some(&ip))
        .await
        .unwrap_err();
    assert_eq!(used.error().status(), 410);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn ma_email_van_gui_khi_khong_con_cong_ty_va_dang_nhap_vao_man_chua_co_cong_ty() {
    let e = setup_env(false).await;
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let ip = e.ip();
    e.svc.email_start(&e.email_b, Some(&ip), true, None).await.unwrap();
    let code = wait_mails(&e.mail, 1)
        .await
        .pop()
        .unwrap()
        .subject
        .rsplit(' ')
        .next()
        .unwrap()
        .to_owned();
    let r = e.svc.email_verify(&e.email_b, &code, Some(&ip), true).await.unwrap();
    assert_eq!(r["no_org"], true);
    assert_eq!(r["user"]["id"], e.owner_b);
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn roi_mot_trong_hai_to_chuc_dang_nhap_vao_to_chuc_con_lai() {
    let e = setup_env(true).await;
    let token = e
        .invite(&e.owner(e.a), &e.email_b.to_uppercase(), OrgRole::Member)
        .await;
    e.accept(&token, InviteProof::User(e.owner_b), "").await.unwrap();
    // Rời B (tổ chức của chính họ) ⇒ vào thẳng A.
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let out = e.login_b("password-b-123").await.unwrap();
    assert_eq!(org_of(&out), i64::from(e.a.id()));
    assert_eq!(out["org"]["role"], "member");
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn bi_quan_tri_khoa_o_cong_ty_duy_nhat_vao_man_chua_co_cong_ty_kem_ten_cong_ty_khoa() {
    let e = setup_env(false).await;
    e.set_member(e.b, e.owner_b, "status = 'locked'").await;
    let r = e.login_b("password-b-123").await.unwrap();
    assert_eq!(r["no_org"], true);
    assert_eq!(r["locked_org"], "Công ty B");
    assert_eq!(
        e.svc.no_org_overview(e.owner_b).await.unwrap()["locked_org"],
        "Công ty B"
    );
    let bad = e.login_b("sai-mat-khau").await.unwrap_err();
    assert_eq!(err_msg(&bad), (401, "Email hoặc mật khẩu không đúng".to_owned()));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn bi_khoa_o_mot_cong_ty_con_cong_ty_khac_thi_vao_cong_ty_do() {
    let e = setup_env(true).await;
    let token = e
        .invite(&e.owner(e.a), &e.email_b.to_uppercase(), OrgRole::Member)
        .await;
    e.accept(&token, InviteProof::User(e.owner_b), "").await.unwrap();
    e.set_member(e.b, e.owner_b, "status = 'locked'").await;
    let r = e.login_b("password-b-123").await.unwrap();
    assert!(r.get("no_org").is_none());
    assert_eq!(org_of(&r), i64::from(e.a.id()));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn khoa_api_to_chuc_da_roi_nhung_con_to_chuc_khac_bao_khong_thuoc_to_chuc_cua_khoa() {
    let e = setup_env(true).await;
    let token = e
        .invite(&e.owner(e.a), &e.email_b.to_uppercase(), OrgRole::Member)
        .await;
    e.accept(&token, InviteProof::User(e.owner_b), "").await.unwrap();
    e.set_member(e.b, e.owner_b, "removed_at = now()").await;
    let ip = e.ip();
    let err = e
        .svc
        .login_third_party(e.b, &e.email_b, "password-b-123", Some(&ip), e.owner_b, true)
        .await
        .unwrap_err();
    assert_eq!(
        err_msg(&err),
        (401, "Tài khoản này không thuộc tổ chức của khoá API".to_owned())
    );
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL), nhiều tổ chức"]
async fn moi_lai_nguoi_dang_bi_khoa_bi_chan_409_va_loi_moi_cu_khong_mo_khoa() {
    let e = setup_env(true).await;
    // Người đang bị khoá trong công ty A.
    tsql(
        &e.db,
        e.a,
        "INSERT INTO users (email, password_hash, full_name, updated_at) VALUES ('khoa@example.com', '', 'Khoá', now())",
    )
    .await;
    tsql(
        &e.db,
        e.a,
        "UPDATE org_members SET status = 'locked' WHERE user_id = (SELECT id FROM users WHERE email = 'khoa@example.com')",
    )
    .await;
    let r = e
        .svc
        .create_invitations(&e.owner(e.a), &["khoa@example.com".to_owned()], OrgRole::Member)
        .await
        .unwrap();
    assert_eq!(r["invited"].as_array().unwrap().len(), 0, "{r}");
    assert_eq!(
        r["errors"][0]["error"],
        "Người này đang bị khoá trong công ty — hãy mở khoá thay vì mời lại."
    );
    let err = e
        .svc
        .create_invitation(&e.owner(e.a), "khoa@example.com", OrgRole::Member)
        .await
        .unwrap_err();
    assert_eq!(err.error().status(), 409);
    // Người đã bị XOÁ (không phải khoá) vẫn mời lại được.
    tsql(
        &e.db,
        e.a,
        "UPDATE org_members SET status = 'active', removed_at = now() WHERE user_id = (SELECT id FROM users WHERE email = 'khoa@example.com')",
    )
    .await;
    e.svc
        .create_invitation(&e.owner(e.a), "khoa@example.com", OrgRole::Member)
        .await
        .unwrap();
}
