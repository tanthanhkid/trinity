//! Route HTTP của team (9 route `/management/teams`), mỗi route khai [`Access`] và mã thành công khớp `contracts/routes.json`.
//! Dịch vụ nằm ở [`crate::teams`]; file này chỉ lo tầng route: extractor K15, kiểm dữ liệu vào, quyền, JSON.
//!
//! Dữ liệu vào: `CreateTeamDto`, `UpdateTeamDto`, `TeamMembersDto` chưa có trong `schema.json` nên kiểm tay đúng thứ tự câu lỗi
//! của class-validator: whitelist trước, rồi từng thuộc tính theo thứ tự khai, decorator khai sau chạy trước.
//!
//! Route tĩnh (`for-filter`, `lead-filter`) khai trước route có tham số như bản Nest.

// AppError/HttpError của kernel là kiểu lỗi chung của handler; giữ nguyên, không bọc Box.
#![allow(clippy::result_large_err)]

use std::sync::Arc;

use axum::Json;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{Extension, FromRequest, Path, Request, State};
use axum::http::{HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use mod_users::guards::Actor;
use serde::Serialize;
use serde_json::{Map, Value};
use trinity_http::router::{Access, AccessDeps, ApiRouter, CurrentUser, RouteSpec};
use trinity_http::validate::query_to_json;
use trinity_kernel::error::{AppError, HttpError};

use crate::Ctx;
use crate::len16;
use crate::teams::{self, COLOR_MSG, CreateTeam, TeamMembers, UpdateTeam, is_hex_color};

const TEAMS: &str = "/api/v1/management/teams";
const ID: &[&str] = &["param.id:ParseIntPipe"];
const TEAM_MEMBER: &[&str] = &["param.id:ParseIntPipe", "param.userId:ParseIntPipe"];

type S = State<Arc<Ctx>>;
type U = Extension<CurrentUser>;

fn fail(e: impl Into<AppError>) -> Response {
    let (status, body) = e.into().response(true);
    (
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        Json(body),
    )
        .into_response()
}

/// Người thực hiện; công ty của token không hợp lệ ⇒ 401 (không rơi về công ty mặc định).
fn actor(u: &CurrentUser) -> Result<Actor, Response> {
    match trinity_db::CompanyRef::new(i64::from(u.user.company_id)) {
        Ok(company) => Ok(Actor {
            user_id: u.user.user_id,
            company,
            role: u.role(),
        }),
        Err(_) => Err(fail(HttpError::unauthorized("Token không hợp lệ hoặc đã hết hạn"))),
    }
}

fn ok<T: Serialize>(r: Result<T, AppError>) -> Response {
    match r {
        Ok(v) => match serde_json::to_string(&v) {
            Ok(text) => {
                let mut resp = Response::new(Body::from(text));
                resp.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json; charset=utf-8"),
                );
                resp
            }
            Err(e) => fail(AppError::internal(e)),
        },
        Err(e) => fail(e),
    }
}

macro_rules! act {
    ($u:expr) => {
        match actor(&$u) {
            Ok(a) => a,
            Err(r) => return r,
        }
    };
}

// ───────────────────────────── bảng route (K14) ─────────────────────────────

/// 9 route của `TeamsController` (bảng so với `routes.json` bởi `trinity check-routes`).
pub fn team_specs() -> Vec<RouteSpec> {
    let org = Access::Admin;
    let by_id = |m: Method, path: &'static str| RouteSpec::new(m, path, org).status_ok(200).param_pipes(ID);
    vec![
        RouteSpec::new(Method::GET, "/api/v1/management/teams/for-filter", Access::Member).status_ok(200),
        RouteSpec::new(Method::GET, "/api/v1/management/teams/lead-filter", Access::Member).status_ok(200),
        // Xem nhóm: mọi thành viên; sửa cấu hình nhóm: Admin.
        RouteSpec::new(Method::GET, TEAMS, Access::Member).status_ok(200),
        RouteSpec::new(Method::POST, TEAMS, org).status_ok(201),
        by_id(Method::PATCH, "/api/v1/management/teams/:id"),
        by_id(Method::DELETE, "/api/v1/management/teams/:id"),
        RouteSpec::new(Method::GET, "/api/v1/management/teams/:id/members", Access::Member)
            .status_ok(200)
            .param_pipes(ID),
        RouteSpec::new(Method::POST, "/api/v1/management/teams/:id/members", org)
            .status_ok(201)
            .param_pipes(ID),
        RouteSpec::new(Method::DELETE, "/api/v1/management/teams/:id/members/:userId", org)
            .status_ok(200)
            .param_pipes(TEAM_MEMBER),
    ]
}

fn pick(table: &[RouteSpec], m: &Method, p: &str) -> RouteSpec {
    table
        .iter()
        .find(|x| x.method == *m && x.path == p)
        .cloned()
        .unwrap_or_else(|| panic!("thiếu spec {m} {p}"))
}

// ───────────────────────────── dữ liệu vào ─────────────────────────────

/// Body JSON như `body-parser` của Express: không phải JSON hoặc rỗng ⇒ `{}`.
struct JsonBody(Value);

impl<St: Send + Sync> FromRequest<St> for JsonBody {
    type Rejection = Response;

    async fn from_request(req: Request, _s: &St) -> Result<Self, Response> {
        let is_json = req
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
            .is_some_and(|ct| ct == "application/json" || ct.ends_with("+json"));
        let bytes: Bytes = to_bytes(req.into_body(), 5 * 1024 * 1024)
            .await
            .map_err(|_| fail(HttpError::payload_too_large("request entity too large")))?;
        if !is_json || bytes.iter().all(u8::is_ascii_whitespace) {
            return Ok(Self(Value::Object(Map::new())));
        }
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(v @ (Value::Object(_) | Value::Array(_))) => Ok(Self(v)),
            _ => Err(fail(HttpError::bad_request("Unexpected token in JSON"))),
        }
    }
}

fn obj(body: &Value) -> Map<String, Value> {
    match body {
        Value::Object(m) => m.clone(),
        _ => Map::new(),
    }
}

/// Lỗi whitelist của `forbidNonWhitelisted`: chạy trước mọi luật của từng thuộc tính.
fn unknown_props(m: &Map<String, Value>, known: &[&str]) -> Vec<String> {
    m.keys()
        .filter(|k| !known.contains(&k.as_str()))
        .map(|k| format!("property {k} should not exist"))
        .collect()
}

/// `Number.isInteger` trên giá trị JSON.
fn is_int(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n.fract() == 0.0)
}

/// Số nguyên đã qua `IsInt` mà không vừa int4 ⇒ 400 trơn (như `validate_into`).
fn int4(v: &Value) -> Result<i32, AppError> {
    match v.as_f64() {
        Some(n) if n.fract() == 0.0 && n >= f64::from(i32::MIN) && n <= f64::from(i32::MAX) =>
        {
            #[allow(clippy::cast_possible_truncation)]
            Ok(n as i32)
        }
        _ => Err(HttpError::nest(400, None).into()),
    }
}

/// Trường chuỗi: `required` ⇒ `@IsString() @MaxLength(max)`; không thì thêm `@IsOptional()` (vắng/`null` bỏ qua). `hex` thêm
/// `@Matches(màu hex)`. Decorator khai sau chạy trước nên báo Matches, MaxLength, IsString.
fn check_str(m: &Map<String, Value>, f: &str, max: usize, flags: (bool, bool), out: &mut Vec<String>) {
    let (required, hex) = flags;
    let too_long = format!("{f} must be shorter than or equal to {max} characters");
    match m.get(f) {
        None | Some(Value::Null) if !required => {}
        Some(Value::String(s)) => {
            if hex && !is_hex_color(s) {
                out.push(COLOR_MSG.to_owned());
            }
            if len16(s) > max {
                out.push(too_long);
            }
        }
        _ => {
            if hex {
                out.push(COLOR_MSG.to_owned());
            }
            out.push(too_long);
            out.push(format!("{f} must be a string"));
        }
    }
}

/// `@IsOptional() @ValidateIf(v !== null) @IsInt()`: vắng/`null` bỏ qua.
fn check_opt_int(m: &Map<String, Value>, f: &str, out: &mut Vec<String>) {
    if let Some(v) = m.get(f)
        && !v.is_null()
        && !is_int(v)
    {
        out.push(format!("{f} must be an integer number"));
    }
}

/// Đổi `team_lead_id` số thực nguyên (`1.0`) về số nguyên để serde nhận; ngoài int4 ⇒ 400.
fn norm_lead(m: &mut Map<String, Value>) -> Result<(), AppError> {
    if let Some(v) = m.get("team_lead_id")
        && !v.is_null()
    {
        let n = int4(v)?;
        m.insert("team_lead_id".to_owned(), Value::from(n));
    }
    Ok(())
}

/// `department` (phòng ban, đã bỏ ở migration 0038) vẫn được nhận cho client cũ nhưng bỏ qua: không lưu, không trả.
const TEAM_KEYS: [&str; 5] = ["name", "department", "description", "team_lead_id", "color"];

/// `CreateTeamDto`.
fn parse_create_team(body: &Value) -> Result<CreateTeam, AppError> {
    let mut m = obj(body);
    let mut e = unknown_props(&m, &TEAM_KEYS);
    check_str(&m, "name", 100, (true, false), &mut e);
    check_str(&m, "description", 500, (false, false), &mut e);
    check_opt_int(&m, "team_lead_id", &mut e);
    check_str(&m, "color", 20, (false, true), &mut e);
    if !e.is_empty() {
        return Err(HttpError::validation(e).into());
    }
    norm_lead(&mut m)?;
    serde_json::from_value(Value::Object(m)).map_err(AppError::internal)
}

/// `UpdateTeamDto`: mọi trường tuỳ chọn; `null` ở `description`/`team_lead_id`/`color` là xoá.
fn parse_update_team(body: &Value) -> Result<UpdateTeam, AppError> {
    let mut m = obj(body);
    let mut e = unknown_props(&m, &TEAM_KEYS);
    check_str(&m, "name", 100, (false, false), &mut e);
    check_str(&m, "description", 500, (false, false), &mut e);
    check_opt_int(&m, "team_lead_id", &mut e);
    check_str(&m, "color", 20, (false, true), &mut e);
    if !e.is_empty() {
        return Err(HttpError::validation(e).into());
    }
    norm_lead(&mut m)?;
    serde_json::from_value(Value::Object(m)).map_err(AppError::internal)
}

/// `TeamMembersDto`: `@IsArray() @ArrayNotEmpty() @ArrayMaxSize(500) @IsInt({ each: true })` (báo ngược thứ tự khai).
fn parse_members(body: &Value) -> Result<TeamMembers, AppError> {
    let m = obj(body);
    let mut e = unknown_props(&m, &["user_ids"]);
    let v = m.get("user_ids");
    let arr = v.and_then(Value::as_array);
    let ints_ok = match (arr, v) {
        (Some(a), _) => a.iter().all(is_int),
        (None, Some(x)) => is_int(x),
        (None, None) => false,
    };
    if !ints_ok {
        e.push("each value in user_ids must be an integer number".to_owned());
    }
    if !arr.is_some_and(|a| a.len() <= 500) {
        e.push("user_ids must contain no more than 500 elements".to_owned());
    }
    if !arr.is_some_and(|a| !a.is_empty()) {
        e.push("user_ids should not be empty".to_owned());
    }
    if arr.is_none() {
        e.push("user_ids must be an array".to_owned());
    }
    if !e.is_empty() {
        return Err(HttpError::validation(e).into());
    }
    let mut user_ids = Vec::new();
    for x in arr.map_or(&[][..], |a| a.as_slice()) {
        user_ids.push(int4(x)?);
    }
    Ok(TeamMembers { user_ids })
}

/// `ParseIntPipe` đã chạy ở router: số ngoài khoảng int4 thì không có bản ghi nào.
fn id_of(raw: &str, what: &str) -> Result<i32, AppError> {
    raw.parse::<i32>()
        .map_err(|_| HttpError::not_found(format!("Không tìm thấy {what}")).into())
}

// ───────────────────────────── team ─────────────────────────────

async fn team_for_filter(State(c): S, Extension(u): U, uri: Uri) -> Response {
    let a = act!(u);
    let q = query_to_json(uri.query().unwrap_or(""));
    let include = q.get("include_unled").and_then(Value::as_str) == Some("true");
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::list_for_filter(&mut conn, include).await
    }
    .await;
    ok(r)
}

async fn team_lead_filter(State(c): S, Extension(u): U) -> Response {
    let a = act!(u);
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::list_team_lead_filter(&mut conn).await
    }
    .await;
    ok(r)
}

async fn team_list(State(c): S, Extension(u): U) -> Response {
    let a = act!(u);
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::find_all(&mut conn).await
    }
    .await;
    ok(r)
}

async fn team_create(State(c): S, Extension(u): U, JsonBody(body): JsonBody) -> Response {
    let a = act!(u);
    let dto = match parse_create_team(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::create(&mut conn, &dto).await
    }
    .await;
    ok(r)
}

async fn team_update(State(c): S, Extension(u): U, Path(id): Path<String>, JsonBody(body): JsonBody) -> Response {
    let a = act!(u);
    let id = match id_of(&id, "team") {
        Ok(i) => i,
        Err(e) => return fail(e),
    };
    let dto = match parse_update_team(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::update(&mut conn, id, &dto).await
    }
    .await;
    ok(r)
}

async fn team_remove(State(c): S, Extension(u): U, Path(id): Path<String>) -> Response {
    let a = act!(u);
    let id = match id_of(&id, "team") {
        Ok(i) => i,
        Err(e) => return fail(e),
    };
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::remove(&mut conn, id).await
    }
    .await;
    ok(r)
}

async fn team_members(State(c): S, Extension(u): U, Path(id): Path<String>) -> Response {
    let a = act!(u);
    let id = match id_of(&id, "team") {
        Ok(i) => i,
        Err(e) => return fail(e),
    };
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::list_members(&mut conn, id).await
    }
    .await;
    ok(r)
}

async fn team_add_members(State(c): S, Extension(u): U, Path(id): Path<String>, JsonBody(body): JsonBody) -> Response {
    let a = act!(u);
    let id = match id_of(&id, "team") {
        Ok(i) => i,
        Err(e) => return fail(e),
    };
    let dto = match parse_members(&body) {
        Ok(d) => d,
        Err(e) => return fail(e),
    };
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::add_members(&mut conn, id, &dto.user_ids).await
    }
    .await;
    ok(r)
}

async fn team_remove_member(State(c): S, Extension(u): U, Path((id, user_id)): Path<(String, String)>) -> Response {
    let a = act!(u);
    let (id, user_id) = match (id_of(&id, "team"), id_of(&user_id, "nhân viên")) {
        (Ok(i), Ok(j)) => (i, j),
        (Err(e), _) | (_, Err(e)) => return fail(e),
    };
    let r: Result<_, AppError> = async {
        let mut conn = c.conn(a.company).await?;
        teams::remove_member(&mut conn, id, user_id).await
    }
    .await;
    ok(r)
}

/// Router của team (state `Arc<Ctx>`).
pub fn team_router(deps: Arc<AccessDeps>) -> ApiRouter<Arc<Ctx>> {
    let s = team_specs();
    ApiRouter::new(deps)
        .route(
            pick(&s, &Method::GET, "/api/v1/management/teams/for-filter"),
            team_for_filter,
        )
        .route(
            pick(&s, &Method::GET, "/api/v1/management/teams/lead-filter"),
            team_lead_filter,
        )
        .route(pick(&s, &Method::GET, TEAMS), team_list)
        .route(pick(&s, &Method::POST, TEAMS), team_create)
        .route(pick(&s, &Method::PATCH, "/api/v1/management/teams/:id"), team_update)
        .route(pick(&s, &Method::DELETE, "/api/v1/management/teams/:id"), team_remove)
        .route(
            pick(&s, &Method::GET, "/api/v1/management/teams/:id/members"),
            team_members,
        )
        .route(
            pick(&s, &Method::POST, "/api/v1/management/teams/:id/members"),
            team_add_members,
        )
        .route(
            pick(&s, &Method::DELETE, "/api/v1/management/teams/:id/members/:userId"),
            team_remove_member,
        )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn team_khop_routes_json() {
        let table = team_specs();
        assert_eq!(table.len(), 9);
        let rep = trinity_http::router::check::check_embedded(&table, false);
        assert!(rep.ok(), "{:#?}", rep.problems);
        assert_eq!(rep.declared, 9);
    }

    fn msgs(r: Result<impl std::fmt::Debug, AppError>) -> Vec<String> {
        match r {
            Err(AppError::Http(h)) => match h.body().message {
                trinity_kernel::error::Message::Many(m) => m,
                trinity_kernel::error::Message::One(m) => vec![m],
            },
            other => panic!("cần lỗi 400, được {other:?}"),
        }
    }

    #[test]
    fn tao_team_hop_le_va_chuan_hoa_so_thuc() {
        let t = parse_create_team(&json!({"name": "A", "team_lead_id": 3.0, "color": "#FFF"})).unwrap();
        assert_eq!(t.name, "A");
        assert_eq!(t.team_lead_id, Some(3));
    }

    #[test]
    fn tao_team_loi_theo_thu_tu_class_validator() {
        let m = msgs(parse_create_team(
            &json!({"zzz": 1, "color": "red", "team_lead_id": "x"}),
        ));
        assert_eq!(m[0], "property zzz should not exist");
        let at = |s: &str| {
            m.iter()
                .position(|x| x == s)
                .unwrap_or_else(|| panic!("thiếu {s}: {m:?}"))
        };
        assert!(at("name must be a string") < at("team_lead_id must be an integer number"));
        assert!(at("team_lead_id must be an integer number") < at(COLOR_MSG));
    }

    #[test]
    fn team_lead_ngoai_int4_la_400_tron() {
        let r = parse_update_team(&json!({"team_lead_id": 3_000_000_000_i64}));
        assert!(matches!(r, Err(AppError::Http(_))));
    }

    #[test]
    fn phong_ban_cu_duoc_nhan_nhung_bo_qua() {
        let t = parse_create_team(&json!({"name": "Nhóm A", "department": "Kinh doanh"})).unwrap();
        assert_eq!(t.name, "Nhóm A");
        assert!(parse_update_team(&json!({"department": "x".repeat(500)})).is_ok());
    }

    #[test]
    fn sua_team_cho_phep_null_de_xoa() {
        let t = parse_update_team(&json!({"description": null, "color": null, "team_lead_id": null})).unwrap();
        assert_eq!(t.description, Some(None));
        assert_eq!(t.team_lead_id, Some(None));
        assert_eq!(t.color, Some(None));
        assert_eq!(t.name, None);
    }

    #[test]
    fn thanh_vien_kiem_dung_cau() {
        let m = msgs(parse_members(&json!({})));
        assert_eq!(
            m,
            [
                "each value in user_ids must be an integer number",
                "user_ids must contain no more than 500 elements",
                "user_ids should not be empty",
                "user_ids must be an array",
            ]
        );
        assert_eq!(parse_members(&json!({"user_ids": [1, 2.0]})).unwrap().user_ids, [1, 2]);
        assert!(parse_members(&json!({"user_ids": [1.5]})).is_err());
    }

    #[test]
    fn id_ngoai_int4_la_404() {
        assert!(matches!(id_of("99999999999", "team"), Err(AppError::Http(_))));
        assert_eq!(id_of("7", "team").unwrap(), 7);
    }
}
