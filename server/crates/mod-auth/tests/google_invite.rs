//! Đăng nhập Google của người được mời chưa có tài khoản (#692) trên Postgres THẬT: mỗi ca một DB trống riêng, hai tổ chức A và B.
//! `TEST_DATABASE_URL=postgresql://<user>@localhost:5432/postgres cargo test -p mod-auth --test google_invite -- --ignored --test-threads=1`
//! Google giả bằng wiremock, id_token ký bằng khoá RSA chỉ dùng cho test (`fixtures/`).

use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use mod_auth::google::{GoogleConfig, GoogleOutcome};
use mod_auth::{Actor, AuthConfig, AuthService, LoginOptions};
use serde_json::{Value, json};
use trinity_auth::jwt;
use trinity_auth::{OrgRole, Security};
use trinity_db::platform::Platform;
use trinity_db::provision::{ProvisionInput, provision_company};
use trinity_db::testing::TestDatabase;
use trinity_db::{CompanyRef, Db};
use trinity_storage::LocalUploadsStore;

const SECRET: &str = "i692-test-secret";
const TEST_KEY: &[u8] = include_bytes!("fixtures/oidc-test-key.pk8.der");
const CLIENT_ID: &str = "trinity-test.apps.googleusercontent.com";

struct Idp {
    server: wiremock::MockServer,
    key: ring::signature::RsaKeyPair,
}

impl Idp {
    async fn start() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let key = ring::signature::RsaKeyPair::from_pkcs8(TEST_KEY).unwrap();
        let server = wiremock::MockServer::start().await;
        let pk = ring::signature::RsaPublicKeyComponents::<Vec<u8>>::from(key.public());
        let jwks = json!({ "keys": [{
            "kty": "RSA", "alg": "RS256", "use": "sig", "kid": "k1",
            "n": URL_SAFE_NO_PAD.encode(&pk.n), "e": URL_SAFE_NO_PAD.encode(&pk.e),
        }]});
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/certs"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(jwks))
            .mount(&server)
            .await;
        Self { server, key }
    }

    fn config(&self) -> GoogleConfig {
        GoogleConfig {
            client_id: CLIENT_ID.into(),
            client_secret: "bi-mat-test".into(),
            redirect_uri: "http://localhost:3000/api/v1/auth/google/callback".into(),
            auth_url: format!("{}/auth", self.server.uri()),
            token_url: format!("{}/token", self.server.uri()),
            jwks_url: format!("{}/certs", self.server.uri()),
        }
    }

    fn sign(&self, claims: &Value, kid: &str) -> String {
        let h = URL_SAFE_NO_PAD.encode(json!({ "alg": "RS256", "kid": kid, "typ": "JWT" }).to_string());
        let p = URL_SAFE_NO_PAD.encode(claims.to_string());
        let input = format!("{h}.{p}");
        let mut sig = vec![0u8; self.key.public().modulus_len()];
        self.key
            .sign(
                &ring::signature::RSA_PKCS1_SHA256,
                &ring::rand::SystemRandom::new(),
                input.as_bytes(),
                &mut sig,
            )
            .unwrap();
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig))
    }

    /// Lần đổi mã kế tiếp trả id_token này (chỉ nhận đúng code + PKCE verifier đúng dạng).
    async fn next_token(&self, id_token: String) {
        self.server.reset().await;
        let _ = self.server.received_requests().await;
        let jwks_again = Self::jwks_of(&self.key);
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/certs"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(jwks_again))
            .mount(&self.server)
            .await;
        wiremock::Mock::given(wiremock::matchers::method("POST"))
            .and(wiremock::matchers::path("/token"))
            .and(wiremock::matchers::body_string_contains("code=ma-google"))
            .and(wiremock::matchers::body_string_contains("code_verifier="))
            .and(wiremock::matchers::body_string_contains(
                "grant_type=authorization_code",
            ))
            .respond_with(
                wiremock::ResponseTemplate::new(200)
                    .set_body_json(json!({ "id_token": id_token, "access_token": "x" })),
            )
            .mount(&self.server)
            .await;
    }

    fn jwks_of(key: &ring::signature::RsaKeyPair) -> Value {
        let pk = ring::signature::RsaPublicKeyComponents::<Vec<u8>>::from(key.public());
        json!({ "keys": [{ "kty": "RSA", "alg": "RS256", "kid": "k1",
            "n": URL_SAFE_NO_PAD.encode(&pk.n), "e": URL_SAFE_NO_PAD.encode(&pk.e) }]})
    }
}

fn claims(nonce: &str, sub: &str, email: &str) -> Value {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    json!({
        "iss": "https://accounts.google.com", "aud": CLIENT_ID, "azp": CLIENT_ID, "sub": sub, "email": email,
        "email_verified": true, "nonce": nonce, "iat": now, "exp": now + 3600, "name": "Người Google",
    })
}

/// Bắt đầu một lượt: (state, nonce) đọc từ URL Google.
fn begin(svc: &AuthService, next: Option<&str>, link: Option<(CompanyRef, i32)>) -> (String, String) {
    let (u, state) = svc.google_begin(next, link).unwrap().unwrap();
    let q: HashMap<String, String> = url::Url::parse(&u).unwrap().query_pairs().into_owned().collect();
    assert_eq!(q["state"], state);
    (state, q["nonce"].clone())
}

fn cb(state: &str) -> HashMap<String, String> {
    HashMap::from([
        ("state".to_owned(), state.to_owned()),
        ("code".to_owned(), "ma-google".to_owned()),
    ])
}

fn location(o: GoogleOutcome) -> String {
    let GoogleOutcome::Redirect(l) = o;
    l
}

struct Env {
    _t: TestDatabase,
    db: Db,
    svc: AuthService,
    idp: Idp,
    a: CompanyRef,
    b: CompanyRef,
    owner_a: i32,
    owner_b: i32,
    n: std::sync::atomic::AtomicU32,
}

async fn setup() -> Env {
    let t = TestDatabase::new("i692").await;
    let db = t.db(6);
    let platform = Platform::new(&db);
    let stamp = std::process::id();
    let prov = |name: &str, email: String| ProvisionInput {
        company_name: name.to_owned(),
        admin_email: email,
        admin_password: "password-692-ok".to_owned(),
        admin_name: format!("Chủ {name}"),
    };
    let ra = provision_company(&db, &platform, &prov("A", format!("chu-a-{stamp}@example.com")))
        .await
        .unwrap();
    let rb = provision_company(&db, &platform, &prov("B", format!("chu-b-{stamp}@example.com")))
        .await
        .unwrap();
    let security = Security::new(db.clone(), platform.clone(), false);
    let cfg = AuthConfig::from_lookup(|k| match k {
        "JWT_SECRET" => Some(SECRET.to_owned()),
        "SIGNUP_ENABLED" => Some("false".to_owned()),
        _ => None,
    })
    .unwrap();
    let dir = std::env::temp_dir().join(format!("i692-uploads-{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let idp = Idp::start().await;
    let svc = AuthService::new(db.clone(), platform, security, LocalUploadsStore::new(&dir), cfg).with_login_options(
        LoginOptions {
            google: Some(idp.config()),
            ..LoginOptions::default()
        },
    );
    Env {
        _t: t,
        db,
        svc,
        idp,
        a: ra.company,
        b: rb.company,
        owner_a: ra.admin_user_id,
        owner_b: rb.admin_user_id,
        n: std::sync::atomic::AtomicU32::new(1),
    }
}

impl Env {
    fn owner(&self, c: CompanyRef) -> Actor {
        Actor {
            user_id: if c == self.a { self.owner_a } else { self.owner_b },
            company: c,
            role: OrgRole::Owner,
        }
    }

    async fn invite(&self, c: CompanyRef, email: &str, role: OrgRole) -> String {
        let r = self
            .svc
            .create_invitations(&self.owner(c), &[email.to_owned()], role)
            .await
            .unwrap();
        assert_eq!(r["errors"], json!([]), "{r}");
        r["invited"][0]["token"].as_str().unwrap().to_owned()
    }

    /// Một lượt Google trọn vẹn (verified email); trả đường chuyển hướng.
    async fn google(&self, next: Option<&str>, sub: &str, email: &str) -> String {
        let (state, nonce) = begin(&self.svc, next, None);
        self.idp
            .next_token(self.idp.sign(&claims(&nonce, sub, email), "k1"))
            .await;
        let n = self.n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let ip = format!("10.6.{}.{}", n / 250, n % 250 + 1);
        location(
            self.svc
                .google_callback(&cb(&state), Some(&state), Some(&ip), true)
                .await,
        )
    }

    async fn count(&self, c: CompanyRef, sql: &str) -> i64 {
        let mut conn = self.db.tenant(c).await.unwrap().acquire().await.unwrap();
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_owned()))
            .fetch_one(&mut *conn)
            .await
            .expect(sql)
    }
}

/// Đổi vé ở `/auth/complete#ticket=…` thành phản hồi token; trả (phản hồi, có `next` trong fragment không).
fn redeem(svc: &AuthService, loc: &str) -> (Value, Option<String>) {
    assert!(loc.starts_with("/auth/complete#ticket="), "{loc}");
    let frag: HashMap<String, String> = form_urlencoded::parse(loc.split('#').nth(1).unwrap().as_bytes())
        .into_owned()
        .collect();
    (svc.redeem_ticket(&frag["ticket"]).unwrap(), frag.get("next").cloned())
}

fn org_of(v: &Value) -> i64 {
    jwt::verify(v["access_token"].as_str().unwrap(), SECRET)
        .unwrap()
        .company_id()
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn google_tu_trang_moi_tao_tai_khoan_va_nhan_loi_moi() {
    let e = setup().await;
    let token = e.invite(e.a, "Moi@Example.com", OrgRole::Admin).await;
    let loc = e
        .google(Some(&format!("/invite/{token}")), "g-moi-1", "moi@example.com")
        .await;
    let (out, next) = redeem(&e.svc, &loc);
    assert_eq!(org_of(&out), i64::from(e.a.id()));
    assert_eq!(next, None, "lời mời đã dùng: không quay lại trang mời");
    let uid = out["user"]["id"].as_i64().unwrap();
    assert_eq!(
        e.count(
            e.a,
            &format!(
                "SELECT count(*) FROM org_members WHERE user_id = {uid} AND role = 'admin' AND removed_at IS NULL"
            )
        )
        .await,
        1
    );
    assert_eq!(
        e.count(e.a, &format!("SELECT count(*) FROM user_identities WHERE user_id = {uid} AND provider = 'google' AND subject = 'g-moi-1'"))
            .await,
        1
    );
    assert_eq!(
        e.count(
            e.a,
            "SELECT count(*) FROM org_invitations WHERE accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL"
        )
        .await,
        1
    );
    // Một lần: dùng lại link mời (người khác) bị từ chối, không tạo thêm tài khoản.
    let loc = e
        .google(Some(&format!("/invite/{token}")), "g-khac", "khac@example.com")
        .await;
    assert!(loc.starts_with("/login?error=google"), "{loc}");
    // Lần sau cùng Google: đăng nhập thường (theo danh tính), vẫn vào tổ chức đó.
    let loc = e.google(None, "g-moi-1", "moi@example.com").await;
    assert_eq!(org_of(&redeem(&e.svc, &loc).0), i64::from(e.a.id()));
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn google_tu_login_nhan_loi_moi_moi_nhat() {
    let e = setup().await;
    let tok_a = e.invite(e.a, "nhieu@example.com", OrgRole::Member).await;
    let _tok_b = e.invite(e.b, "nhieu@example.com", OrgRole::Member).await;
    let loc = e.google(None, "g-nhieu", "nhieu@example.com").await;
    let (out, _) = redeem(&e.svc, &loc);
    assert_eq!(org_of(&out), i64::from(e.b.id()), "lời mời mới nhất");
    // Lời mời của A vẫn còn chờ, nhận được bình thường sau đó.
    assert_eq!(
        e.count(
            e.a,
            "SELECT count(*) FROM org_invitations WHERE accepted_at IS NULL AND revoked_at IS NULL"
        )
        .await,
        1
    );
    let _ = tok_a;
}

#[tokio::test]
#[ignore = "cần Postgres (TEST_DATABASE_URL)"]
async fn google_khac_email_loi_moi_hoac_khong_co_loi_moi_van_bi_tu_choi() {
    let e = setup().await;
    let token = e.invite(e.a, "duoc-moi@example.com", OrgRole::Member).await;
    // Email Google khác email được mời, đi bằng link mời.
    let loc = e
        .google(Some(&format!("/invite/{token}")), "g-sai", "nguoi-la@example.com")
        .await;
    assert!(loc.starts_with("/login?error=google"), "{loc}");
    // Không lời mời nào cho email này.
    let loc = e.google(None, "g-khong", "khong-moi@example.com").await;
    assert!(loc.starts_with("/login?error=google"), "{loc}");
    assert!(loc.contains("ch%C6%B0a+c%C3%B3+t%C3%A0i+kho%E1%BA%A3n"), "{loc}");
    for em in ["nguoi-la@example.com", "khong-moi@example.com"] {
        assert_eq!(
            e.count(e.a, &format!("SELECT count(*) FROM users WHERE lower(email) = '{em}'"))
                .await,
            0,
            "{em}"
        );
    }
    // Lời mời chưa bị tiêu.
    assert_eq!(
        e.count(
            e.a,
            "SELECT count(*) FROM org_invitations WHERE accepted_at IS NULL AND revoked_at IS NULL"
        )
        .await,
        1
    );
    // Lời mời hết hạn / đã thu hồi ⇒ không nhận.
    let tok2 = e.invite(e.a, "het-han@example.com", OrgRole::Member).await;
    let mut conn = e.db.tenant(e.a).await.unwrap().acquire().await.unwrap();
    sqlx::query(
        "UPDATE org_invitations SET expires_at = now() - interval '1 hour' WHERE lower(email) = 'het-han@example.com'",
    )
    .execute(&mut *conn)
    .await
    .unwrap();
    drop(conn);
    let loc = e
        .google(Some(&format!("/invite/{tok2}")), "g-het", "het-han@example.com")
        .await;
    assert!(loc.starts_with("/login?error=google"), "{loc}");
}
