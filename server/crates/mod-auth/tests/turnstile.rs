//! Cloudflare Turnstile cho các endpoint đăng nhập công khai: `siteverify` giả bằng wiremock (không gọi mạng thật),
//! DB lười (không cần Postgres — cổng Turnstile chạy trước mọi truy vấn).
//! `cargo test -p mod-auth --test turnstile`

use std::net::IpAddr;
use std::sync::Arc;

use mod_auth::turnstile::{FAILED_MESSAGE, OnUnavailable, Turnstile, TurnstileError, action};
use mod_auth::{AuthConfig, AuthFail, AuthService, LoginOptions, StaticGrants, UserGrants};
use serde_json::json;
use trinity_auth::Security;
use trinity_db::platform::Platform;
use trinity_db::{Db, DbConfig};
use trinity_kernel::error::Message;
use trinity_storage::LocalUploadsStore;
use wiremock::matchers::{body_string_contains, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SECRET: &str = "1x0000000000000000000000000000000AA";
const HOST: &str = "crm.example.test";
/// Khoá giới hạn tốc độ của [`ip`].
const IPK: Option<&str> = Some("203.0.113.7");

fn service(turnstile: Option<Turnstile>) -> AuthService<StaticGrants> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let db = Db::connect_lazy(&DbConfig::new("postgresql://khong-dung@127.0.0.1:1/khong_co")).unwrap();
    let platform = Platform::new(&db, None);
    let security = Security::new(db.clone(), platform.clone(), false);
    let cfg = AuthConfig::from_lookup(|k| (k == "JWT_SECRET").then(|| "turnstile-test".to_owned())).unwrap();
    let dir = std::env::temp_dir().join(format!("turnstile-{}", std::process::id()));
    AuthService::new(
        db,
        platform,
        security,
        StaticGrants(UserGrants::default()),
        LocalUploadsStore::new(&dir),
        cfg,
    )
    .with_login_options(LoginOptions {
        turnstile,
        ..LoginOptions::default()
    })
}

fn verifier(server: &MockServer) -> Turnstile {
    let _ = rustls::crypto::ring::default_provider().install_default();
    Turnstile::new(
        SECRET,
        Some("1x00000000000000000000AA".to_owned()),
        vec![HOST.to_owned()],
        format!("{}/turnstile/v0/siteverify", server.uri()),
    )
}

async fn answer(server: &MockServer, body: serde_json::Value) {
    Mock::given(method("POST"))
        .and(path("/turnstile/v0/siteverify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(body))
        .mount(server)
        .await;
}

fn ok_body(action: &str) -> serde_json::Value {
    json!({ "success": true, "hostname": HOST, "action": action, "challenge_ts": "2026-11-28T10:00:00.000Z", "error-codes": [] })
}

fn msg(e: &AuthFail) -> (u16, String) {
    let m = match e.error().body().message {
        Message::One(s) => s,
        Message::Many(v) => v.join("; "),
    };
    (e.error().status(), m)
}

fn ip() -> Option<IpAddr> {
    Some("203.0.113.7".parse().unwrap())
}

#[tokio::test]
async fn khong_cau_hinh_thi_bo_qua() {
    let svc = service(None);
    svc.check_turnstile(None, None, None, action::EMAIL_START, OnUnavailable::Reject)
        .await
        .unwrap();
    assert_eq!(svc.login_methods()["turnstile_site_key"], serde_json::Value::Null);
}

#[tokio::test]
async fn token_dung_qua_va_gui_du_secret_response_remoteip() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/turnstile/v0/siteverify"))
        .and(body_string_contains(format!("secret={SECRET}")))
        .and(body_string_contains("response=token-tot"))
        .and(body_string_contains("remoteip=203.0.113.7"))
        .respond_with(ResponseTemplate::new(200).set_body_json(ok_body(action::EMAIL_START)))
        .expect(1)
        .mount(&server)
        .await;
    let svc = service(Some(verifier(&server)));
    assert_eq!(svc.login_methods()["turnstile_site_key"], "1x00000000000000000000AA");
    svc.check_turnstile(Some("token-tot"), IPK, ip(), action::EMAIL_START, OnUnavailable::Reject)
        .await
        .unwrap();
}

#[tokio::test]
async fn thieu_token_khong_goi_cloudflare() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(ok_body(action::EMAIL_START)))
        .expect(0)
        .mount(&server)
        .await;
    let svc = service(Some(verifier(&server)));
    for t in [None, Some(""), Some("   ")] {
        let e = svc
            .check_turnstile(t, IPK, ip(), action::EMAIL_START, OnUnavailable::Reject)
            .await
            .unwrap_err();
        assert_eq!(msg(&e), (400, FAILED_MESSAGE.to_owned()));
    }
    let long = "a".repeat(2049);
    let e = svc
        .check_turnstile(Some(&long), IPK, ip(), action::EMAIL_START, OnUnavailable::Allow)
        .await
        .unwrap_err();
    assert_eq!(msg(&e).0, 400);
}

#[tokio::test]
async fn token_sai_het_han_dung_lai_bi_chan() {
    let server = MockServer::start().await;
    answer(
        &server,
        json!({ "success": false, "error-codes": ["invalid-input-response"] }),
    )
    .await;
    let svc = service(Some(verifier(&server)));
    // Kể cả chế độ cho qua khi Cloudflare lỗi: token sai vẫn là 400.
    for mode in [OnUnavailable::Reject, OnUnavailable::Allow] {
        let e = svc
            .check_turnstile(Some("token-xau"), IPK, ip(), action::PASSWORD_LOGIN, mode)
            .await
            .unwrap_err();
        assert_eq!(msg(&e), (400, FAILED_MESSAGE.to_owned()));
    }
}

#[tokio::test]
async fn hostname_hoac_action_khac_bi_chan() {
    let server = MockServer::start().await;
    answer(
        &server,
        json!({ "success": true, "hostname": "trang-khac.example", "action": action::EMAIL_START }),
    )
    .await;
    let t = verifier(&server);
    assert!(matches!(
        t.verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Rejected(_))
    ));

    let server = MockServer::start().await;
    answer(&server, ok_body(action::PASSWORD_LOGIN)).await;
    let t = verifier(&server);
    assert!(matches!(
        t.verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Rejected(_))
    ));
    // Hostname khác hoa thường vẫn khớp; không đặt APP_PUBLIC_URL ⇒ không kiểm hostname.
    let server = MockServer::start().await;
    answer(
        &server,
        json!({ "success": true, "hostname": "CRM.Example.TEST", "action": action::INVITE_CODE }),
    )
    .await;
    verifier(&server)
        .verify(Some("x"), None, action::INVITE_CODE)
        .await
        .unwrap();
    let no_host = Turnstile::new(
        SECRET,
        None,
        vec![],
        format!("{}/turnstile/v0/siteverify", server.uri()),
    );
    no_host.verify(Some("x"), None, action::INVITE_CODE).await.unwrap();
}

#[tokio::test]
async fn cloudflare_loi_dong_cho_gui_thu_mo_cho_mat_khau() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(502))
        .mount(&server)
        .await;
    let svc = service(Some(verifier(&server)));
    let e = svc
        .check_turnstile(Some("x"), IPK, ip(), action::EMAIL_START, OnUnavailable::Reject)
        .await
        .unwrap_err();
    assert_eq!(msg(&e), (400, FAILED_MESSAGE.to_owned()));
    svc.check_turnstile(Some("x"), IPK, ip(), action::PASSWORD_LOGIN, OnUnavailable::Allow)
        .await
        .unwrap();

    // `internal-error` của Cloudflare cũng là "không xác minh được", không phải token sai.
    let server = MockServer::start().await;
    answer(&server, json!({ "success": false, "error-codes": ["internal-error"] })).await;
    assert!(matches!(
        verifier(&server).verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Unavailable(_))
    ));

    // Không kết nối được (cổng đóng) ⇒ không treo, không panic.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dead = Arc::new(Turnstile::new(SECRET, None, vec![], "http://127.0.0.1:1/siteverify"));
    assert!(matches!(
        dead.verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Unavailable(_))
    ));
    // JSON hỏng.
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_string("<html>"))
        .mount(&server)
        .await;
    assert!(matches!(
        verifier(&server).verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Unavailable(_))
    ));
}

#[tokio::test]
async fn cloudflare_cham_qua_5_giay_thi_bo() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(ok_body(action::EMAIL_START))
                .set_delay(std::time::Duration::from_secs(8)),
        )
        .mount(&server)
        .await;
    let started = std::time::Instant::now();
    assert!(matches!(
        verifier(&server).verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Unavailable(_))
    ));
    assert!(started.elapsed() < std::time::Duration::from_secs(7));
}

#[tokio::test]
async fn thieu_action_bi_chan() {
    let server = MockServer::start().await;
    answer(&server, json!({ "success": true, "hostname": HOST })).await;
    assert!(matches!(
        verifier(&server).verify(Some("x"), None, action::EMAIL_START).await,
        Err(TurnstileError::Rejected(_))
    ));
}

#[tokio::test]
async fn gioi_han_theo_ip_chay_truoc_cloudflare() {
    use mod_auth::login::MAX_TURNSTILE_PER_IP_WINDOW;
    let server = MockServer::start().await;
    // Token giả: Cloudflare chỉ được hỏi đúng bằng trần, sau đó 429 mà không gọi siteverify nữa.
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "success": false, "error-codes": ["invalid-input-response"] })),
        )
        .expect(u64::from(MAX_TURNSTILE_PER_IP_WINDOW) + 2)
        .mount(&server)
        .await;
    let svc = service(Some(verifier(&server)));
    for _ in 0..MAX_TURNSTILE_PER_IP_WINDOW {
        let e = svc
            .check_turnstile(Some("gia"), IPK, ip(), action::EMAIL_START, OnUnavailable::Reject)
            .await
            .unwrap_err();
        assert_eq!(e.error().status(), 400);
    }
    // Mọi endpoint có Turnstile chung một xô theo IP, kể cả thiếu token.
    for (t, a) in [(Some("gia"), action::PASSWORD_LOGIN), (None, action::INVITE_CODE)] {
        let e = svc
            .check_turnstile(t, IPK, ip(), a, OnUnavailable::Allow)
            .await
            .unwrap_err();
        assert_eq!(e.error().status(), 429);
        assert!(e.retry_after().is_some());
    }
    // IP khác vẫn đi tiếp.
    let other: Option<IpAddr> = Some("198.51.100.9".parse().unwrap());
    let e = svc
        .check_turnstile(
            Some("gia"),
            Some("198.51.100.9"),
            other,
            action::EMAIL_START,
            OnUnavailable::Reject,
        )
        .await
        .unwrap_err();
    assert_eq!(e.error().status(), 400);
    // IP không tin được (remote_ip None): một xô chung, chưa đầy.
    let e = svc
        .check_turnstile(Some("gia"), IPK, None, action::EMAIL_START, OnUnavailable::Reject)
        .await
        .unwrap_err();
    assert_eq!(e.error().status(), 400);
}
