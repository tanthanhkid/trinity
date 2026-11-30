//! Bảng route và handler của M01 (K14): 23 route `/api/v1/auth/*` (không gồm `/auth/teams`, thuộc `mod-apikeys`). Mỗi route khai
//! [`Access`] bắt buộc, quyền và mã thành công khớp `contracts/routes.json`. Token trả trong body (bản TS không đặt cookie).

#![allow(clippy::result_large_err)]

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::body::{Bytes, to_bytes};
use axum::extract::{DefaultBodyLimit, Extension, Multipart, Path, Query, Request, State};
use axum::handler::Handler;
use axum::http::{Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};
use trinity_db::{CompanyRef, Db};
use trinity_http::edge::body::read_field_limited;
use trinity_http::edge::client_ip::{ClientIp, ClientIpResolver, resolve_client_ip};
use trinity_http::router::{Access, AccessDeps, ApiRouter, CurrentUser, RouteSpec};
use trinity_kernel::error::{AppError, HttpError};

use crate::org::OrgPatch;
use crate::turnstile::{OnUnavailable, action};
use crate::{
    Actor, AuthFail, AuthService, InviteProof, Patch, Upload, dto, invitable_roles, parse_invite_role,
    role_from_legacy_id,
};

const INVITATIONS: &str = "/api/v1/auth/invitations";
const SINGLE: &str = "/api/v1/auth/settings/single-session";
const ID_PIPE: &[&str] = &["param.id:ParseIntPipe"];
const SETTINGS: Access = Access::Admin;
const USERS_MANAGE: Access = Access::Admin;
/// `FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } })`.
const AVATAR_MAX_BYTES: usize = 5 * 1024 * 1024;
const RATE_LIMIT_MESSAGE: &str = "Quá nhiều lần thử, vui lòng thử lại sau";

/// Trạng thái dùng chung của router M01.
pub struct AuthCtx {
    pub auth: Arc<AuthService>,
    pub db: Db,
    pub ip: Arc<ClientIpResolver>,
    /// Xác thực token tuỳ chọn ở route công khai `POST /invite/:token/accept` (đang đăng nhập thì nhận bằng tài khoản đó).
    pub authn: Arc<trinity_auth::Authenticator>,
}

type S = State<Arc<AuthCtx>>;
type U = Extension<CurrentUser>;

/// Bảng route của module (18 dòng), so với `routes.json` bởi `trinity check-routes`.
pub fn specs() -> Vec<RouteSpec> {
    let post = |p: &'static str, a: Access, code: u16| RouteSpec::new(Method::POST, p, a).status_ok(code);
    let get = |p: &'static str, a: Access| RouteSpec::new(Method::GET, p, a).status_ok(200);
    vec![
        post("/api/v1/auth/login", Access::Public, 200),
        post("/api/v1/auth/register", Access::Public, 201),
        get("/api/v1/auth/signup-enabled", Access::Public),
        post("/api/v1/auth/refresh", Access::Public, 200),
        post("/api/v1/auth/logout", Access::Member, 200),
        get("/api/v1/auth/me", Access::Member),
        RouteSpec::new(Method::PATCH, "/api/v1/auth/password", Access::Member).status_ok(200),
        post("/api/v1/auth/reset-password", Access::Member, 200),
        RouteSpec::new(Method::PATCH, "/api/v1/auth/profile", Access::Member).status_ok(200),
        post("/api/v1/auth/profile/avatar", Access::Member, 201),
        get(SINGLE, Access::Member),
        RouteSpec::new(Method::PATCH, SINGLE, SETTINGS).status_ok(200),
        post(INVITATIONS, USERS_MANAGE, 201),
        get(INVITATIONS, USERS_MANAGE),
        get("/api/v1/auth/invitations/roles", USERS_MANAGE),
        post("/api/v1/auth/invitations/:id/revoke", USERS_MANAGE, 200).param_pipes(ID_PIPE),
        post("/api/v1/auth/invitations/preview", Access::Public, 200),
        post("/api/v1/auth/invitations/accept", Access::Public, 201),
    ]
}

const ORG_INVITATIONS: &str = "/api/v1/org/invitations";

/// Route tổ chức và lời mời (PR C, mô hình Claude Team). Mỗi route có tool MCP tương ứng trừ route xoá/huỷ (không có tool
/// xoá) và route nhận lời mời / chuyển tổ chức (luồng đăng nhập của người dùng, cấp token).
pub fn org_specs() -> Vec<RouteSpec> {
    vec![
        RouteSpec::new(Method::GET, "/api/v1/orgs", Access::Member).status_ok(200),
        RouteSpec::new(Method::POST, "/api/v1/orgs", Access::Member).status_ok(201),
        RouteSpec::new(Method::POST, "/api/v1/orgs/:id/switch", Access::Member)
            .status_ok(200)
            .param_pipes(ID_PIPE),
        RouteSpec::new(Method::GET, "/api/v1/org", Access::Member).status_ok(200),
        RouteSpec::new(Method::PATCH, "/api/v1/org", Access::Admin).status_ok(200),
        RouteSpec::new(Method::DELETE, "/api/v1/org", Access::Owner).status_ok(200),
        RouteSpec::new(Method::GET, ORG_INVITATIONS, Access::Admin).status_ok(200),
        RouteSpec::new(Method::POST, ORG_INVITATIONS, Access::Admin).status_ok(201),
        RouteSpec::new(Method::DELETE, "/api/v1/org/invitations/:id", Access::Admin)
            .status_ok(200)
            .param_pipes(ID_PIPE),
        RouteSpec::new(Method::POST, "/api/v1/org/invitations/:id/resend", Access::Admin)
            .status_ok(200)
            .param_pipes(ID_PIPE),
        RouteSpec::new(Method::GET, "/api/v1/invite/:token", Access::Public).status_ok(200),
        RouteSpec::new(Method::POST, "/api/v1/invite/:token/accept", Access::Public).status_ok(200),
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

/// Lỗi của `AuthService`: 429 của giới hạn tốc độ có dạng `{ statusCode, message, retryAfter }` (đối tượng thuần của
/// `HttpException`), còn lại là lỗi HTTP thường.
pub fn auth_fail(e: AuthFail) -> Response {
    match e.retry_after() {
        Some(retry) => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "statusCode": 429, "message": RATE_LIMIT_MESSAGE, "retryAfter": retry })),
        )
            .into_response(),
        None => fail(e.error().clone()),
    }
}

fn res(r: Result<Value, AuthFail>) -> Response {
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => auth_fail(e),
    }
}

/// Công ty của token không hợp lệ ⇒ 401 (đóng, KHÔNG rơi về công ty mặc định).
fn company_of(u: &CurrentUser) -> Result<CompanyRef, Response> {
    CompanyRef::new(i64::from(u.user.company_id))
        .map_err(|_| fail(HttpError::unauthorized("Token không hợp lệ hoặc đã hết hạn")))
}

macro_rules! company {
    ($u:expr) => {
        match company_of(&$u) {
            Ok(c) => c,
            Err(r) => return r,
        }
    };
}

fn actor_of(u: &CurrentUser, company: CompanyRef) -> Actor {
    Actor {
        user_id: u.user.user_id,
        company,
        role: u.role(),
    }
}

/// Như [`read_body`] nhưng ĐÒI `Content-Type: application/json` (415 nếu không): cho route ghi dùng cookie `SameSite`, chặn form
/// chéo trang gửi thân không phải JSON.
pub async fn read_body_strict(req: Request) -> Result<Value, Response> {
    let is_json = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        });
    if !is_json {
        return Err(fail(HttpError::new(415, "Content-Type phải là application/json")));
    }
    read_body(req).await
}

/// Body JSON như `body-parser` của Express: không phải JSON hoặc rỗng ⇒ `{}`, hỏng ⇒ 400.
pub async fn read_body(req: Request) -> Result<Value, Response> {
    let is_json = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| {
            ct.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        });
    let bytes: Bytes = to_bytes(req.into_body(), 5 * 1024 * 1024)
        .await
        .map_err(|_| fail(HttpError::payload_too_large("request entity too large")))?;
    if !is_json || bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Value::Object(Map::new()));
    }
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(v @ (Value::Object(_) | Value::Array(_))) => Ok(v),
        _ => Err(fail(HttpError::bad_request("Unexpected token in JSON"))),
    }
}

/// IP khách (đã qua lớp K16), thân JSON và token Turnstile (header hoặc body) của request.
struct Input {
    client: ClientIp,
    body: Value,
    turnstile: Option<String>,
}

impl Input {
    /// Khoá IP cho giới hạn tốc độ và nhật ký (IP khách, hoặc IP peer khi không tin được).
    fn ip(&self) -> Option<&str> {
        Some(self.client.rate_key.as_str())
    }

    /// IP khách có tin được để so với IP văn phòng không.
    fn trusted(&self) -> bool {
        self.client.ip.is_some()
    }
}

async fn input(c: &AuthCtx, req: Request) -> Result<Input, Response> {
    let client = resolve_client_ip(&c.ip, &req);
    let header_token = crate::turnstile::token_from(req.headers(), &Value::Null);
    let body = read_body(req).await?;
    let turnstile = header_token.or_else(|| crate::turnstile::token_from(&axum::http::HeaderMap::new(), &body));
    Ok(Input {
        client,
        body,
        turnstile,
    })
}

/// Cổng Turnstile của endpoint công khai (chưa cấu hình ⇒ cho qua). `remoteip` chỉ gửi IP khách tin được.
async fn turnstile_gate(c: &AuthCtx, i: &Input, action: &str, on_unavailable: OnUnavailable) -> Result<(), Response> {
    c.auth
        .check_turnstile(i.turnstile.as_deref(), i.ip(), i.client.ip, action, on_unavailable)
        .await
        .map_err(auth_fail)
}

macro_rules! gate {
    ($c:expr, $i:expr, $action:expr, $mode:expr) => {
        if let Err(r) = turnstile_gate(&$c, &$i, $action, $mode).await {
            return r;
        }
    };
}

macro_rules! inp {
    ($c:expr, $req:expr) => {
        match input(&$c, $req).await {
            Ok(i) => i,
            Err(r) => return r,
        }
    };
}

fn id_of(raw: &str) -> Result<i32, AppError> {
    raw.parse::<i32>()
        .map_err(|_| HttpError::not_found("Không tìm thấy lời mời").into())
}

// ---------------------------------------------------------------- công khai

async fn login(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    // Cloudflare lỗi thì vẫn cho đăng nhập mật khẩu (đã có giới hạn tốc độ, không gửi thư ra ngoài).
    gate!(c, i, action::PASSWORD_LOGIN, OnUnavailable::Allow);
    match dto::login(&i.body) {
        Ok(d) => res(c.auth.login(&d.email, &d.password, i.ip(), i.trusted()).await),
        Err(e) => fail(e),
    }
}

async fn register(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::register(&i.body) {
        Ok(d) => {
            let fut = c.auth.register(
                &d.company_name,
                &d.email,
                &d.password,
                &d.full_name,
                i.ip(),
                i.trusted(),
            );
            res(fut.await)
        }
        Err(e) => fail(e),
    }
}

async fn signup_enabled(State(c): S) -> Response {
    Json(json!({ "enabled": c.auth.signup_enabled() })).into_response()
}

async fn refresh(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::refresh(&i.body) {
        Ok(token) => res(c.auth.refresh(&token).await),
        Err(e) => fail(e),
    }
}

async fn preview(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::invitation_token(&i.body) {
        Ok(token) => res(c.auth.preview_invitation(&token).await),
        Err(e) => fail(e),
    }
}

async fn accept(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::accept_invitation(&i.body) {
        Ok(d) => {
            let proof = match (&d.code, &d.password) {
                (Some(code), _) => InviteProof::Code(code),
                (None, p) => InviteProof::Password(p.as_deref().unwrap_or("")),
            };
            let fut = c
                .auth
                .accept_invitation_with(&d.token, &d.full_name, proof, i.ip(), i.trusted());
            res(fut.await)
        }
        Err(e) => fail(e),
    }
}

// ---------------------------------------------------------------- đã đăng nhập

async fn logout(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::logout(&i.body) {
        Ok(token) => res(c.auth.logout(co, u.user.user_id, token.as_deref()).await),
        Err(e) => fail(e),
    }
}

async fn me(State(c): S, Extension(u): U) -> Response {
    res(c.auth.get_me(company!(u), u.user.user_id).await)
}

async fn change_password(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::change_password(&i.body) {
        Ok((current, new)) => res(c.auth.change_password(co, u.user.user_id, &current, &new, i.ip()).await),
        Err(e) => fail(e),
    }
}

async fn reset_password(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::reset_my_password(&i.body) {
        Ok(current) => res(c.auth.reset_my_password(co, u.user.user_id, &current, i.ip()).await),
        Err(e) => fail(e),
    }
}

/// `Patch<String>` ⇒ `Patch<&str>`.
fn patch_str(p: &Patch<String>) -> Patch<&str> {
    match p {
        Patch::Keep => Patch::Keep,
        Patch::Clear => Patch::Clear,
        Patch::Set(s) => Patch::Set(s.as_str()),
    }
}

async fn update_profile(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::update_profile(&i.body) {
        Ok(p) => {
            let fut = c
                .auth
                .update_profile(co, u.user.user_id, p.full_name.as_deref(), patch_str(&p.phone));
            res(fut.await)
        }
        Err(e) => fail(e),
    }
}

/// `FileInterceptor('file')` của multer: trường tệp duy nhất tên `file` (tệp khác hoặc trùng ⇒ 400 `Unexpected field`),
/// vượt 5 MB ⇒ 413 `File too large`.
async fn read_avatar(mut mp: Multipart) -> Result<Option<Upload>, HttpError> {
    let mut out: Option<Upload> = None;
    while let Some(mut f) = mp
        .next_field()
        .await
        .map_err(|_| HttpError::bad_request("Bad Request"))?
    {
        if f.file_name().is_none() {
            // Trường chữ không dùng tới: bỏ qua nhưng vẫn đọc hết để multipart đi tiếp.
            read_field_limited(&mut f, 1024 * 1024).await?;
            continue;
        }
        if f.name() != Some("file") || out.is_some() {
            return Err(HttpError::bad_request("Unexpected field"));
        }
        let content_type = f.content_type().unwrap_or("text/plain").to_owned();
        let bytes = read_field_limited(&mut f, AVATAR_MAX_BYTES).await?;
        out = Some(Upload {
            bytes: bytes.to_vec(),
            content_type,
        });
    }
    Ok(out)
}

async fn upload_avatar(State(c): S, Extension(u): U, mp: Multipart) -> Response {
    let co = company!(u);
    match read_avatar(mp).await {
        Ok(file) => res(c.auth.upload_avatar(co, u.user.user_id, file).await),
        Err(e) => fail(e),
    }
}

// ---------------------------------------------------------------- cấu hình

async fn single_get(State(c): S, Extension(u): U) -> Response {
    Json(c.auth.single_session_config(company!(u)).await).into_response()
}

async fn single_update(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::enabled(&i.body) {
        Ok(en) => res(c.auth.update_single_session_config(co, en, u.user.user_id).await),
        Err(e) => fail(e),
    }
}

// ---------------------------------------------------------------- lời mời

/// Vai trò của body lời mời: `role` (`admin`/`member`, web mới) hoặc `role_id` (1 = Quản trị, 2 = Thành viên, API cũ).
fn invite_role_of(body: &Value) -> Result<trinity_auth::OrgRole, HttpError> {
    if let Some(r) = body.get("role").and_then(Value::as_str) {
        return parse_invite_role(r).ok_or_else(|| HttpError::bad_request("role phải là admin hoặc member"));
    }
    match body.get("role_id").and_then(Value::as_i64) {
        Some(id) => i32::try_from(id)
            .ok()
            .and_then(role_from_legacy_id)
            .ok_or_else(|| HttpError::not_found("Không tìm thấy vai trò")),
        None => Ok(trinity_auth::OrgRole::Member),
    }
}

async fn invitation_create(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    let email = match dto::create_invitation(&i.body) {
        Ok(v) => v,
        Err(e) => return fail(e),
    };
    let role = match invite_role_of(&i.body) {
        Ok(r) => r,
        Err(e) => return fail(e),
    };
    res(c.auth.create_invitation(&actor_of(&u, co), &email, role).await)
}

async fn invitation_roles() -> Response {
    Json(invitable_roles()).into_response()
}

async fn invitation_list(State(c): S, Extension(u): U, Query(q): Query<HashMap<String, String>>) -> Response {
    let co = company!(u);
    let pending_only = !matches!(q.get("all").map(String::as_str), Some("1" | "true"));
    res(c.auth.list_invitations(co, pending_only, None).await)
}

async fn invitation_revoke(State(c): S, Extension(u): U, Path(id): Path<String>) -> Response {
    let co = company!(u);
    match id_of(&id) {
        Ok(id) => res(c.auth.revoke_invitation(co, id).await),
        Err(e) => fail(e),
    }
}

// ---------------------------------------------------------------- tổ chức (PR C)

async fn orgs_list(State(c): S, Extension(u): U) -> Response {
    res(c.auth.my_orgs(company!(u), u.user.user_id).await)
}

async fn orgs_create(State(c): S, Extension(u): U, req: Request) -> Response {
    let i = inp!(c, req);
    let name = i.body.get("name").and_then(Value::as_str).unwrap_or("").to_owned();
    res(c.auth.create_my_org(u.user.user_id, &name, i.ip()).await)
}

async fn orgs_switch(State(c): S, Extension(u): U, Path(id): Path<String>, req: Request) -> Response {
    let i = inp!(c, req);
    match id.parse::<i64>() {
        Ok(id) => res(c.auth.switch_org(u.user.user_id, id, i.ip()).await),
        Err(_) => fail(HttpError::not_found("Không tìm thấy tổ chức")),
    }
}

async fn org_get(State(c): S, Extension(u): U) -> Response {
    res(c.auth.current_org(company!(u), u.role()).await)
}

async fn org_patch(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    let mut patch = OrgPatch::default();
    match i.body.get("name") {
        None => {}
        Some(Value::String(n)) => patch.name = Some(n.clone()),
        Some(_) => return fail(HttpError::bad_request("name phải là chuỗi")),
    }
    match i.body.get("logo_url") {
        None => {}
        Some(Value::Null) => patch.logo_url = Some(None),
        Some(Value::String(l)) => patch.logo_url = Some(Some(l.clone())),
        Some(_) => return fail(HttpError::bad_request("logo_url phải là chuỗi hoặc null")),
    }
    if patch.name.is_none() && patch.logo_url.is_none() {
        return fail(HttpError::bad_request("Không có gì để sửa (name, logo_url)"));
    }
    res(c.auth.update_org(co, u.user.user_id, &patch).await)
}

async fn org_delete(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    let confirm = i
        .body
        .get("confirm_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    res(c.auth.delete_org(co, u.user.user_id, &confirm).await)
}

async fn org_invitations_list(State(c): S, Extension(u): U, Query(q): Query<HashMap<String, String>>) -> Response {
    invitation_list(State(c), Extension(u), Query(q)).await
}

async fn org_invitations_create(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    let emails: Vec<String> = match (i.body.get("emails"), i.body.get("email")) {
        (Some(Value::Array(a)), _) => a.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        (Some(Value::String(s)), _) | (None, Some(Value::String(s))) => s
            .split([',', ';', '\n', ' '])
            .map(str::to_owned)
            .filter(|e| !e.trim().is_empty())
            .collect(),
        _ => {
            return fail(HttpError::bad_request(
                "Cần emails (mảng email hoặc chuỗi phân cách bằng dấu phẩy)",
            ));
        }
    };
    let role = match invite_role_of(&i.body) {
        Ok(r) => r,
        Err(e) => return fail(e),
    };
    res(c.auth.create_invitations(&actor_of(&u, co), &emails, role).await)
}

async fn org_invitations_revoke(State(c): S, Extension(u): U, Path(id): Path<String>) -> Response {
    invitation_revoke(State(c), Extension(u), Path(id)).await
}

async fn org_invitations_resend(State(c): S, Extension(u): U, Path(id): Path<String>) -> Response {
    let co = company!(u);
    match id_of(&id) {
        Ok(id) => res(c.auth.resend_invitation(&actor_of(&u, co), id).await),
        Err(e) => fail(e),
    }
}

async fn invite_preview(State(c): S, Path(token): Path<String>) -> Response {
    res(c.auth.invite_preview(&token).await)
}

/// `POST /invite/:token/accept`: đang đăng nhập (header Authorization hợp lệ) ⇒ nhận bằng tài khoản đó (email phải trùng email
/// được mời); không ⇒ cần `code` (mã gửi tới email được mời qua `/auth/invitations/send-code`) và `full_name` nếu chưa có tài khoản.
async fn invite_accept(State(c): S, Path(token): Path<String>, req: Request) -> Response {
    let bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let i = inp!(c, req);
    let full_name = i.body.get("full_name").and_then(Value::as_str).unwrap_or("").to_owned();
    let code = i.body.get("code").and_then(Value::as_str).map(str::to_owned);
    let user = match &bearer {
        // Token «chưa có công ty» (vừa rời công ty cuối) nhận lời mời bằng chính tài khoản đó.
        Some(b) => match c.authn.authenticate_no_org(Some(b)).await {
            Ok(u) => Some(u.user_id),
            Err(_) => match c.authn.authenticate(Some(b)).await {
                Ok(u) => Some(u.user_id),
                Err(e) => return fail(HttpError::from(e)),
            },
        },
        None => None,
    };
    let proof = match (user, &code) {
        (Some(uid), _) => InviteProof::User(uid),
        (None, Some(code)) => InviteProof::Code(code),
        (None, None) => {
            return fail(HttpError::bad_request(
                "Đăng nhập bằng email được mời, hoặc nhập mã xác nhận gửi tới email đó",
            ));
        }
    };
    res(c
        .auth
        .accept_invitation_with(&token, &full_name, proof, i.ip(), i.trusted())
        .await)
}

// ---------------------------------------------------------------- đăng nhập không mật khẩu (#675)

const ACCOUNT_PASSWORD: &str = "/api/v1/auth/account/password";
const NO_ORG_ME: &str = "/api/v1/auth/no-org/me";
const NO_ORG_ORGS: &str = "/api/v1/auth/no-org/orgs";
const NO_ORG_ACCEPT: &str = "/api/v1/auth/no-org/invitations/:id/accept";
const NO_ORG_LOGOUT: &str = "/api/v1/auth/no-org/logout";

/// Route đăng nhập không mật khẩu (#675), chỉ có ở bản Rust (`RUST_ONLY_*` của `trinity-http::router::check`). Không có tool
/// MCP: đây là luồng người dùng tự đăng nhập/tự quản lý cách đăng nhập của mình, không phải tính năng cho agent.
pub fn login_specs() -> Vec<RouteSpec> {
    let post = |p: &'static str, a: Access| RouteSpec::new(Method::POST, p, a).status_ok(200);
    let get = |p: &'static str, a: Access| RouteSpec::new(Method::GET, p, a).status_ok(200);
    vec![
        get("/api/v1/auth/methods", Access::Public),
        post("/api/v1/auth/email/start", Access::Public),
        post("/api/v1/auth/email/verify", Access::Public),
        post("/api/v1/auth/email/callback", Access::Public),
        // Chuyển hướng: handler tự đặt 302.
        RouteSpec::new(Method::GET, "/api/v1/auth/google/start", Access::Public),
        RouteSpec::new(Method::GET, "/api/v1/auth/google/callback", Access::Public),
        post("/api/v1/auth/ticket", Access::Public),
        post("/api/v1/auth/invitations/send-code", Access::Public),
        // Trạng thái «chưa có công ty»: Public ở guard chung, tự xác thực bằng token riêng (`authenticate_no_org`).
        get(NO_ORG_ME, Access::Public),
        post(NO_ORG_ORGS, Access::Public),
        post(NO_ORG_ACCEPT, Access::Public),
        post(NO_ORG_LOGOUT, Access::Public),
        get("/api/v1/auth/account", Access::Member),
        post("/api/v1/auth/google/link", Access::Member),
        RouteSpec::new(Method::DELETE, "/api/v1/auth/account/identities/google", Access::Member).status_ok(200),
        RouteSpec::new(Method::PUT, ACCOUNT_PASSWORD, Access::Member).status_ok(200),
        RouteSpec::new(Method::DELETE, ACCOUNT_PASSWORD, Access::Member).status_ok(200),
    ]
}

fn bearer_of(req: &Request) -> Option<String> {
    req.headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
}

/// Xác thực token «chưa có công ty» của request (route công khai tự gọi): trả id tài khoản.
async fn no_org_user(c: &AuthCtx, bearer: Option<&str>) -> Result<i32, Response> {
    c.authn
        .authenticate_no_org(bearer)
        .await
        .map(|u| u.user_id)
        .map_err(|e| fail(HttpError::from(e)))
}

async fn no_org_me(State(c): S, req: Request) -> Response {
    let uid = match no_org_user(&c, bearer_of(&req).as_deref()).await {
        Ok(u) => u,
        Err(r) => return r,
    };
    res(c.auth.no_org_overview(uid).await)
}

/// `POST /auth/no-org/orgs`: tạo công ty đầu tiên (kiểm hạn mức gói và trần 20 như `POST /orgs`), xong cấp token công ty.
async fn no_org_create(State(c): S, req: Request) -> Response {
    let bearer = bearer_of(&req);
    let uid = match no_org_user(&c, bearer.as_deref()).await {
        Ok(u) => u,
        Err(r) => return r,
    };
    if let Err(e) = c.auth.no_org_throttle(uid).await {
        return auth_fail(e);
    }
    let i = inp!(c, req);
    let name = i.body.get("name").and_then(Value::as_str).unwrap_or("").to_owned();
    res(c.auth.create_my_org(uid, &name, i.ip()).await)
}

/// `POST /auth/no-org/invitations/:id/accept`: nhận một lời mời đang chờ gửi tới email của mình, xong cấp token công ty.
async fn no_org_accept(State(c): S, Path(id): Path<String>, req: Request) -> Response {
    let bearer = bearer_of(&req);
    let uid = match no_org_user(&c, bearer.as_deref()).await {
        Ok(u) => u,
        Err(r) => return r,
    };
    if let Err(e) = c.auth.no_org_throttle(uid).await {
        return auth_fail(e);
    }
    let i = inp!(c, req);
    match id_of(&id) {
        Ok(id) => res(c.auth.accept_pending_invitation(uid, id, i.ip()).await),
        Err(e) => fail(e),
    }
}

/// `POST /auth/no-org/logout`: thu hồi token «chưa có công ty» đã cấp (khi không còn công ty nào); web bỏ token.
async fn no_org_logout(State(c): S, req: Request) -> Response {
    match no_org_user(&c, bearer_of(&req).as_deref()).await {
        Ok(uid) => res(c.auth.no_org_logout(uid).await),
        Err(r) => r,
    }
}

fn user_agent(req: &Request) -> Option<String> {
    req.headers()
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
}

/// Giá trị một cookie trong header `Cookie`.
pub fn cookie_value(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.trim().to_owned())
}

fn state_cookie(value: &str, max_age: u32, secure: bool) -> String {
    let secure = if secure { "; Secure" } else { "" };
    format!(
        "{}={value}; Path={}; Max-Age={max_age}; HttpOnly; SameSite=Lax{secure}",
        crate::google::STATE_COOKIE,
        crate::google::STATE_COOKIE_PATH
    )
}

fn redirect(location: &str, cookie: Option<String>) -> Response {
    let mut r = (StatusCode::FOUND, [(header::LOCATION, location.to_owned())]).into_response();
    r.headers_mut()
        .insert(header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    if let Some(c) = cookie
        && let Ok(v) = axum::http::HeaderValue::from_str(&c)
    {
        r.headers_mut().append(header::SET_COOKIE, v);
    }
    r
}

async fn methods(State(c): S) -> Response {
    Json(c.auth.login_methods()).into_response()
}

async fn email_start(State(c): S, req: Request) -> Response {
    let ua = user_agent(&req);
    let i = inp!(c, req);
    gate!(c, i, action::EMAIL_START, OnUnavailable::Reject);
    match dto::email_start(&i.body) {
        Ok(email) => res(c.auth.email_start(&email, i.ip(), i.trusted(), ua.as_deref()).await),
        Err(e) => fail(e),
    }
}

async fn email_verify(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::email_verify(&i.body) {
        Ok((email, code)) => res(c.auth.email_verify(&email, &code, i.ip(), i.trusted()).await),
        Err(e) => fail(e),
    }
}

async fn email_callback(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::secret(&i.body, "token") {
        Ok(token) => res(c.auth.email_link(&token, i.ip(), i.trusted()).await),
        Err(e) => fail(e),
    }
}

async fn google_start(State(c): S, Query(q): Query<HashMap<String, String>>) -> Response {
    match c.auth.google_begin(q.get("next").map(String::as_str), None) {
        Ok(Some((url, state))) => redirect(&url, Some(state_cookie(&state, 600, c.auth.google_secure_cookie()))),
        Ok(None) => fail(HttpError::not_found("Đăng nhập bằng Google chưa được bật")),
        Err(e) => auth_fail(e),
    }
}

async fn google_callback(State(c): S, Query(q): Query<HashMap<String, String>>, req: Request) -> Response {
    let client = resolve_client_ip(&c.ip, &req);
    let cookie = cookie_value(req.headers(), crate::google::STATE_COOKIE);
    let crate::google::GoogleOutcome::Redirect(to) = c
        .auth
        .google_callback(
            &q,
            cookie.as_deref(),
            Some(client.rate_key.as_str()),
            client.ip.is_some(),
        )
        .await;
    // Xoá cookie state (dùng một lần).
    redirect(&to, Some(state_cookie("", 0, c.auth.google_secure_cookie())))
}

async fn ticket(State(c): S, req: Request) -> Response {
    let i = inp!(c, req);
    match dto::secret(&i.body, "ticket") {
        Ok(t) => res(c.auth.redeem_ticket(&t)),
        Err(e) => fail(e),
    }
}

async fn invitation_send_code(State(c): S, req: Request) -> Response {
    let ua = user_agent(&req);
    let i = inp!(c, req);
    gate!(c, i, action::INVITE_CODE, OnUnavailable::Reject);
    match dto::invitation_token(&i.body) {
        Ok(token) => res(c
            .auth
            .invitation_send_code(&token, i.ip(), i.trusted(), ua.as_deref())
            .await),
        Err(e) => fail(e),
    }
}

async fn account(State(c): S, Extension(u): U) -> Response {
    res(c.auth.account_overview(company!(u), u.user.user_id).await)
}

async fn google_link(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    let next = i.body.get("next").and_then(Value::as_str);
    match c
        .auth
        .google_begin(next.or(Some("/settings")), Some((co, u.user.user_id)))
    {
        Ok(Some((url, state))) => {
            let mut r = Json(json!({ "url": url })).into_response();
            if let Ok(v) = axum::http::HeaderValue::from_str(&state_cookie(&state, 600, c.auth.google_secure_cookie()))
            {
                r.headers_mut().append(header::SET_COOKIE, v);
            }
            r
        }
        Ok(None) => fail(HttpError::not_found("Đăng nhập bằng Google chưa được bật")),
        Err(e) => auth_fail(e),
    }
}

async fn google_unlink(State(c): S, Extension(u): U) -> Response {
    res(c.auth.unlink_google(company!(u), u.user.user_id).await)
}

async fn password_set(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::set_password(&i.body) {
        Ok((current, new)) => res(c
            .auth
            .set_account_password(co, u.user.user_id, current.as_deref(), &new, i.ip())
            .await),
        Err(e) => fail(e),
    }
}

async fn password_remove(State(c): S, Extension(u): U, req: Request) -> Response {
    let co = company!(u);
    let i = inp!(c, req);
    match dto::remove_password(&i.body) {
        Ok(current) => res(c
            .auth
            .remove_account_password(co, u.user.user_id, &current, i.ip())
            .await),
        Err(e) => fail(e),
    }
}

/// Router của M01 (state `Arc<AuthCtx>`).
pub fn api_router(deps: Arc<AccessDeps>) -> ApiRouter<Arc<AuthCtx>> {
    let mut s = specs();
    s.extend(login_specs());
    s.extend(org_specs());
    let spec = |m: &Method, p: &str| {
        s.iter()
            .find(|x| x.method == *m && x.path == p)
            .cloned()
            .unwrap_or_else(|| panic!("thiếu spec {m} {p}"))
    };
    let limit = || DefaultBodyLimit::max(AVATAR_MAX_BYTES + 1024 * 1024);
    ApiRouter::new(deps)
        .route(spec(&Method::POST, "/api/v1/auth/login"), login)
        .route(spec(&Method::POST, "/api/v1/auth/register"), register)
        .route(spec(&Method::GET, "/api/v1/auth/signup-enabled"), signup_enabled)
        .route(spec(&Method::POST, "/api/v1/auth/refresh"), refresh)
        .route(spec(&Method::POST, "/api/v1/auth/logout"), logout)
        .route(spec(&Method::GET, "/api/v1/auth/me"), me)
        .route(spec(&Method::PATCH, "/api/v1/auth/password"), change_password)
        .route(spec(&Method::POST, "/api/v1/auth/reset-password"), reset_password)
        .route(spec(&Method::PATCH, "/api/v1/auth/profile"), update_profile)
        .route(
            spec(&Method::POST, "/api/v1/auth/profile/avatar"),
            upload_avatar.layer(limit()),
        )
        .route(spec(&Method::GET, SINGLE), single_get)
        .route(spec(&Method::PATCH, SINGLE), single_update)
        .route(spec(&Method::POST, INVITATIONS), invitation_create)
        .route(spec(&Method::GET, INVITATIONS), invitation_list)
        .route(spec(&Method::GET, "/api/v1/auth/invitations/roles"), invitation_roles)
        .route(
            spec(&Method::POST, "/api/v1/auth/invitations/:id/revoke"),
            invitation_revoke,
        )
        .route(spec(&Method::POST, "/api/v1/auth/invitations/preview"), preview)
        .route(spec(&Method::POST, "/api/v1/auth/invitations/accept"), accept)
        .route(spec(&Method::GET, "/api/v1/orgs"), orgs_list)
        .route(spec(&Method::POST, "/api/v1/orgs"), orgs_create)
        .route(spec(&Method::POST, "/api/v1/orgs/:id/switch"), orgs_switch)
        .route(spec(&Method::GET, "/api/v1/org"), org_get)
        .route(spec(&Method::PATCH, "/api/v1/org"), org_patch)
        .route(spec(&Method::DELETE, "/api/v1/org"), org_delete)
        .route(spec(&Method::GET, ORG_INVITATIONS), org_invitations_list)
        .route(spec(&Method::POST, ORG_INVITATIONS), org_invitations_create)
        .route(
            spec(&Method::DELETE, "/api/v1/org/invitations/:id"),
            org_invitations_revoke,
        )
        .route(
            spec(&Method::POST, "/api/v1/org/invitations/:id/resend"),
            org_invitations_resend,
        )
        .route(spec(&Method::GET, "/api/v1/invite/:token"), invite_preview)
        .route(spec(&Method::POST, "/api/v1/invite/:token/accept"), invite_accept)
        .route(spec(&Method::GET, "/api/v1/auth/methods"), methods)
        .route(spec(&Method::POST, "/api/v1/auth/email/start"), email_start)
        .route(spec(&Method::POST, "/api/v1/auth/email/verify"), email_verify)
        .route(spec(&Method::POST, "/api/v1/auth/email/callback"), email_callback)
        .route(spec(&Method::GET, "/api/v1/auth/google/start"), google_start)
        .route(spec(&Method::GET, "/api/v1/auth/google/callback"), google_callback)
        .route(spec(&Method::POST, "/api/v1/auth/ticket"), ticket)
        .route(
            spec(&Method::POST, "/api/v1/auth/invitations/send-code"),
            invitation_send_code,
        )
        .route(spec(&Method::GET, NO_ORG_ME), no_org_me)
        .route(spec(&Method::POST, NO_ORG_ORGS), no_org_create)
        .route(spec(&Method::POST, NO_ORG_ACCEPT), no_org_accept)
        .route(spec(&Method::POST, NO_ORG_LOGOUT), no_org_logout)
        .route(spec(&Method::GET, "/api/v1/auth/account"), account)
        .route(spec(&Method::POST, "/api/v1/auth/google/link"), google_link)
        .route(
            spec(&Method::DELETE, "/api/v1/auth/account/identities/google"),
            google_unlink,
        )
        .route(spec(&Method::PUT, ACCOUNT_PASSWORD), password_set)
        .route(spec(&Method::DELETE, ACCOUNT_PASSWORD), password_remove)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn khop_hop_dong_routes_json() {
        let table = specs();
        assert_eq!(table.len(), 18);
        let rep = trinity_http::router::check::check_embedded(&table, false);
        assert!(rep.ok(), "{:#?}", rep.problems);
        assert_eq!(rep.declared, 18);
        assert!(table.iter().all(|r| r.path.starts_with("/api/v1/auth/")));
    }

    #[test]
    fn route_to_chuc_khop_routes_json() {
        let table = org_specs();
        let rep = trinity_http::router::check::check_embedded(&table, false);
        assert!(rep.ok(), "{:#?}", rep.problems);
        assert_eq!(rep.declared, table.len());
        let owner: Vec<_> = table
            .iter()
            .filter(|r| r.access == Access::Owner)
            .map(|r| r.path)
            .collect();
        assert_eq!(owner, ["/api/v1/org"]);
    }

    #[test]
    fn route_dang_nhap_khong_mat_khau_chi_co_o_rust() {
        let table = login_specs();
        assert_eq!(table.len(), 17);
        let rep = trinity_http::router::check::check_embedded(&table, false);
        assert!(rep.ok(), "{:#?}", rep.problems);
        assert_eq!(rep.declared, 0, "không trùng route nào trong routes.json");
    }

    #[test]
    fn doc_cookie() {
        let mut h = axum::http::HeaderMap::new();
        h.insert(header::COOKIE, "a=1; trinity_google_state=abc ; b=2".parse().unwrap());
        assert_eq!(cookie_value(&h, "trinity_google_state").as_deref(), Some("abc"));
        assert_eq!(cookie_value(&h, "x"), None);
        let c = state_cookie("s", 600, true);
        assert!(
            c.contains("HttpOnly")
                && c.contains("SameSite=Lax")
                && c.contains("Secure")
                && c.contains("Path=/api/v1/auth/google")
        );
        assert!(!state_cookie("s", 600, false).contains("Secure"));
    }
}
