//! Bảng route K14 và handler của `/api/v1/platform-admin/*`. Mọi route khai `Access::Public` (không dùng token công ty); route
//! cần đăng nhập tự kiểm phiên admin (cookie `trinity_pa`) và trả 401 khi thiếu/hết hạn. Route ghi (POST/PATCH) đòi
//! `Content-Type: application/json` (cùng `SameSite=Strict` của cookie, chặn gửi chéo trang).

#![allow(clippy::result_large_err)]

use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use mod_auth::routes::read_body_strict;
use serde_json::json;
use trinity_http::edge::client_ip::{ClientIpResolver, resolve_client_ip};
use trinity_http::router::{Access, AccessDeps, ApiRouter, RouteSpec};
use trinity_kernel::error::{AppError, HttpError};

use crate::dto::{OrgPlanChange, OtpRequest, OtpVerify, PasswordLogin, PlanChange, UsersQuery};
use crate::service::{NONCE_COOKIE, REQUEST_MESSAGE, SESSION_TTL_SECS, Service, UNAUTHORIZED};

pub const BASE: &str = "/api/v1/platform-admin";
/// Tên cookie phiên admin.
pub const COOKIE: &str = "trinity_pa";

pub struct Ctx {
    pub svc: Arc<Service>,
    pub ip: Arc<ClientIpResolver>,
}

type S = State<Arc<Ctx>>;

/// Bảng route của module (10 dòng), so với `routes.json` bởi `trinity check-routes`.
pub fn specs() -> Vec<RouteSpec> {
    vec![
        RouteSpec::new(Method::POST, "/api/v1/platform-admin/otp/request", Access::Public).status_ok(200),
        RouteSpec::new(Method::POST, "/api/v1/platform-admin/otp/verify", Access::Public).status_ok(200),
        RouteSpec::new(Method::GET, "/api/v1/platform-admin/methods", Access::Public).status_ok(200),
        RouteSpec::new(Method::POST, "/api/v1/platform-admin/password/login", Access::Public).status_ok(200),
        RouteSpec::new(Method::POST, "/api/v1/platform-admin/logout", Access::Public).status_ok(200),
        RouteSpec::new(Method::GET, "/api/v1/platform-admin/me", Access::Public).status_ok(200),
        RouteSpec::new(Method::GET, "/api/v1/platform-admin/users", Access::Public).status_ok(200),
        RouteSpec::new(Method::PATCH, "/api/v1/platform-admin/users/plan", Access::Public).status_ok(200),
        RouteSpec::new(Method::GET, "/api/v1/platform-admin/orgs", Access::Public).status_ok(200),
        RouteSpec::new(Method::PATCH, "/api/v1/platform-admin/orgs/plan", Access::Public).status_ok(200),
    ]
}

fn fail(e: impl Into<AppError>) -> Response {
    let (status, body) = e.into().response(true);
    (
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        Json(body),
    )
        .into_response()
}

fn no_store(mut r: Response) -> Response {
    r.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// Giá trị cookie `name` (dùng lại của mod-auth); cookie rỗng coi như không có.
pub fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    mod_auth::routes::cookie_value(headers, name).filter(|v| !v.is_empty())
}

/// Chuỗi `Set-Cookie` cấp phiên (`max_age = 0` để xoá).
pub fn set_cookie(token: &str, max_age: i64, secure: bool) -> String {
    format!(
        "{COOKIE}={token}; Path={BASE}; Max-Age={max_age}; HttpOnly; SameSite=Strict{}",
        if secure { "; Secure" } else { "" }
    )
}

/// Cookie nonce của mã OTP (httpOnly, Strict, chỉ gửi tới `/api/v1/platform-admin`); `max_age = 0` để xoá.
/// Nonce hợp lệ: chuỗi base64url do máy chủ sinh (32 byte ⇒ 43 ký tự), chặn giá trị lạ nhồi vào cookie.
fn valid_nonce(n: &str) -> bool {
    n.len() == 43 && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn nonce_cookie(nonce: &str, max_age: i64, secure: bool) -> String {
    format!(
        "{NONCE_COOKIE}={nonce}; Path={BASE}; Max-Age={max_age}; HttpOnly; SameSite=Strict{}",
        if secure { "; Secure" } else { "" }
    )
}

const OTP_TTL_SECS: i64 = crate::service::OTP_TTL_MINUTES * 60;

fn with_cookie(mut r: Response, value: &str) -> Response {
    if let Ok(v) = HeaderValue::from_str(value) {
        r.headers_mut().append(header::SET_COOKIE, v);
    }
    r
}

/// Email admin của phiên (cookie), hoặc 401.
async fn admin_of(c: &Ctx, headers: &HeaderMap) -> Result<String, Response> {
    let token = cookie_value(headers, COOKIE).ok_or_else(|| fail(HttpError::unauthorized(UNAUTHORIZED)))?;
    match c.svc.session_email(&token).await {
        Ok(Some(email)) => Ok(email),
        Ok(None) => Err(fail(HttpError::unauthorized(UNAUTHORIZED))),
        Err(e) => Err(fail(e)),
    }
}

macro_rules! admin {
    ($c:expr, $req:expr) => {
        match admin_of(&$c, $req.headers()).await {
            Ok(e) => e,
            Err(r) => return r,
        }
    };
}

async fn otp_request(State(c): S, req: Request) -> Response {
    let ip = resolve_client_ip(&c.ip, &req).rate_key;
    let old_nonce = cookie_value(req.headers(), NONCE_COOKIE).filter(|n| valid_nonce(n));
    let body = match read_body_strict(req).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let dto = match OtpRequest::parse(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    // Nonce của mã: đặt cookie httpOnly cho MỌI email (trả lời không lộ email nào thuộc danh sách); mã chỉ nhập được từ trình duyệt này.
    // Trình duyệt đã có nonce hợp lệ thì GIỮ nguyên (gửi lại mã không đổi "trình duyệt", để trần theo trình duyệt có nghĩa).
    let nonce = match old_nonce {
        Some(n) => n,
        None => match Service::new_nonce() {
            Ok(n) => n,
            Err(e) => return fail(e),
        },
    };
    match c.svc.request_otp(&dto.email, &ip, &nonce).await {
        Ok(()) => {
            let cookie = nonce_cookie(&nonce, OTP_TTL_SECS, c.svc.config().cookie_secure);
            no_store(with_cookie(
                Json(json!({ "message": REQUEST_MESSAGE, "expires_in": OTP_TTL_SECS })).into_response(),
                &cookie,
            ))
        }
        Err(e) => fail(e),
    }
}

async fn otp_verify(State(c): S, req: Request) -> Response {
    let ip = resolve_client_ip(&c.ip, &req).rate_key;
    let nonce = cookie_value(req.headers(), NONCE_COOKIE).unwrap_or_default();
    let body = match read_body_strict(req).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let dto = match OtpVerify::parse(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    match c.svc.verify_otp(&dto.email, &dto.code, &nonce, &ip).await {
        Ok(s) => {
            let cookie = set_cookie(&s.token, SESSION_TTL_SECS, c.svc.config().cookie_secure);
            // Xong việc: xoá cookie nonce.
            let resp = with_cookie(
                Json(json!({ "email": s.email, "expires_in": SESSION_TTL_SECS })).into_response(),
                &cookie,
            );
            no_store(with_cookie(resp, &nonce_cookie("", 0, c.svc.config().cookie_secure)))
        }
        Err(e) => fail(e),
    }
}

/// Web hỏi cách đăng nhập nào đang bật (không lộ email nào có mật khẩu).
async fn methods(State(c): S) -> Response {
    no_store(Json(json!({ "otp": true, "password": c.svc.config().password_enabled() })).into_response())
}

async fn password_login(State(c): S, req: Request) -> Response {
    let ip = resolve_client_ip(&c.ip, &req).rate_key;
    let body = match read_body_strict(req).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let dto = match PasswordLogin::parse(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    match c.svc.password_login(&dto.email, &dto.password, &ip).await {
        Ok(s) => {
            let cookie = set_cookie(&s.token, SESSION_TTL_SECS, c.svc.config().cookie_secure);
            no_store(with_cookie(
                Json(json!({ "email": s.email, "expires_in": SESSION_TTL_SECS })).into_response(),
                &cookie,
            ))
        }
        Err(e) => fail(e),
    }
}

async fn logout(State(c): S, req: Request) -> Response {
    let token = cookie_value(req.headers(), COOKIE);
    if let Err(r) = read_body_strict(req).await {
        return r;
    }
    if let Some(t) = token
        && let Err(e) = c.svc.logout(&t).await
    {
        return fail(e);
    }
    let cookie = set_cookie("", 0, c.svc.config().cookie_secure);
    no_store(with_cookie(Json(json!({ "ok": true })).into_response(), &cookie))
}

async fn me(State(c): S, req: Request) -> Response {
    let email = admin!(c, req);
    no_store(Json(json!({ "email": email })).into_response())
}

async fn users(State(c): S, Query(pairs): Query<Vec<(String, String)>>, req: Request) -> Response {
    let _admin = admin!(c, req);
    let q = match UsersQuery::parse(&pairs) {
        Ok(q) => q,
        Err(e) => return fail(e),
    };
    match c.svc.list_users(&q).await {
        Ok(v) => no_store(Json(v).into_response()),
        Err(e) => fail(e),
    }
}

async fn change_plan(State(c): S, req: Request) -> Response {
    let admin = admin!(c, req);
    let body = match read_body_strict(req).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let dto = match PlanChange::parse(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    match c.svc.change_plan(&admin, &dto).await {
        Ok(v) => no_store(Json(v).into_response()),
        Err(e) => fail(e),
    }
}

async fn orgs(State(c): S, Query(pairs): Query<Vec<(String, String)>>, req: Request) -> Response {
    let _admin = admin!(c, req);
    let q = match UsersQuery::parse(&pairs) {
        Ok(q) => q,
        Err(e) => return fail(e),
    };
    match c.svc.list_orgs(&q).await {
        Ok(v) => no_store(Json(v).into_response()),
        Err(e) => fail(e),
    }
}

async fn change_org_plan(State(c): S, req: Request) -> Response {
    let admin = admin!(c, req);
    let body = match read_body_strict(req).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    let dto = match OrgPlanChange::parse(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    match c.svc.change_org_plan(&admin, &dto).await {
        Ok(v) => no_store(Json(v).into_response()),
        Err(e) => fail(e),
    }
}

/// Router của module (state `Arc<Ctx>`).
pub fn api_router(deps: Arc<AccessDeps>) -> ApiRouter<Arc<Ctx>> {
    let s = specs();
    let spec = |m: &Method, p: &str| {
        s.iter()
            .find(|x| x.method == *m && x.path == p)
            .cloned()
            .unwrap_or_else(|| panic!("thiếu spec {m} {p}"))
    };
    ApiRouter::new(deps)
        .route(spec(&Method::POST, "/api/v1/platform-admin/otp/request"), otp_request)
        .route(spec(&Method::POST, "/api/v1/platform-admin/otp/verify"), otp_verify)
        .route(spec(&Method::GET, "/api/v1/platform-admin/methods"), methods)
        .route(
            spec(&Method::POST, "/api/v1/platform-admin/password/login"),
            password_login,
        )
        .route(spec(&Method::POST, "/api/v1/platform-admin/logout"), logout)
        .route(spec(&Method::GET, "/api/v1/platform-admin/me"), me)
        .route(spec(&Method::GET, "/api/v1/platform-admin/users"), users)
        .route(spec(&Method::PATCH, "/api/v1/platform-admin/users/plan"), change_plan)
        .route(spec(&Method::GET, "/api/v1/platform-admin/orgs"), orgs)
        .route(
            spec(&Method::PATCH, "/api/v1/platform-admin/orgs/plan"),
            change_org_plan,
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doc_cookie_theo_ten() {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("a=1; trinity_pa=abc; b=2"));
        assert_eq!(cookie_value(&h, COOKIE).as_deref(), Some("abc"));
        assert_eq!(cookie_value(&h, "khong_co"), None);
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("trinity_pa="));
        assert_eq!(cookie_value(&h, COOKIE), None);
    }

    #[test]
    fn cookie_phien_httponly_strict() {
        let c = set_cookie("tok", 100, true);
        assert!(c.contains("HttpOnly") && c.contains("SameSite=Strict") && c.contains("Secure"));
        assert!(c.contains("Path=/api/v1/platform-admin"));
        assert!(!set_cookie("tok", 100, false).contains("Secure"));
    }
}
