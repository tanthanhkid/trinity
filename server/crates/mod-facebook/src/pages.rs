//! Kết nối Fanpage (`facebook-pages.service.ts`): đăng nhập Facebook ⇒ lấy page token (mã hoá) ⇒ đăng ký webhook ⇒ kiểm hạn.
//! Hàm nhận `&mut PgConnection` đã gắn công ty và trả `AppError` của K05; tầng route chỉ việc: extractor K15 → `validate()` →
//! hàm ở đây → JSON. Quyền `integrations.webhooks` cho mọi route trừ callback OAuth (công khai, xác thực bằng `state`).

// AppError/HttpError của kernel là kiểu lỗi chung của handler; giữ nguyên, không bọc Box.
#![allow(clippy::result_large_err)]

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use sqlx::{PgConnection, Postgres, QueryBuilder};
use trinity_db::models::FacebookPage;
use trinity_db::pg_error::app_error;
use trinity_db::platform::{Platform, RouteKind, conflict_from_trigger};
use trinity_db::types::Timestamp;
use trinity_db::{CompanyRef, Db, TenantConn};
use trinity_integrations::webhooks::secret::{Key, decrypt_secret, encrypt_secret, load_secret_key};
use trinity_kernel::error::{AppError, HttpError};

use crate::config::{
    Env, FACEBOOK_SOCIAL_SCOPES, SUBSCRIBED_FIELDS, comment_automation_enabled, connect_scopes, dialog_auth_params,
    form_encode, is_facebook_configured, load_facebook_config, login_config_id, oauth_redirect_uri, subscribed_fields,
};
use crate::graph::{GraphApiError, GraphClient, GraphPage, TokenDebug, utf16_prefix};

/// Một Page đã đủ trường để nối (`id`, `name`, `access_token`).
#[derive(Debug, Clone)]
struct ConnectPage {
    id: String,
    name: String,
    access_token: String,
    tasks: Option<Vec<String>>,
    picture: Option<String>,
}

impl ConnectPage {
    /// Thiếu một trong ba trường ⇒ `None`: bản Node ném lỗi ở `slice`/`encryptSecret` và tính là Page lỗi.
    fn from_graph(p: &GraphPage) -> Option<Self> {
        Some(Self {
            id: p.id.clone().filter(|s| !s.is_empty())?,
            name: p.name.clone()?,
            access_token: p.access_token.clone().filter(|s| !s.is_empty())?,
            tasks: p.tasks.clone(),
            picture: p.picture_url().map(str::to_owned),
        })
    }
}
use crate::state::{jwt_secret, sign_state, verify_state};

#[allow(clippy::needless_pass_by_value)]
fn db(e: sqlx::Error) -> AppError {
    app_error(&e)
}

fn platform_db(d: trinity_db::DbError) -> AppError {
    HttpError::new(500, d.to_string()).into()
}

/// Môi trường gọi của một công ty: nguồn env, client Graph (đã gắn `observer` của công ty), nền tảng đa công ty.
pub struct Ctx<'a> {
    /// Kết nối chỉ được giữ trong từng bước đọc/ghi DB, KHÔNG giữ khi gọi Graph (HTTP chậm không được chiếm kết nối pool).
    pub db: &'a Db,
    pub env: &'a Env,
    pub graph: &'a GraphClient,
    pub platform: &'a Platform,
    pub company: CompanyRef,
}

/// Xin một kết nối đã gắn công ty cho một bước DB.
async fn acquire(ctx: &Ctx<'_>) -> Result<TenantConn, AppError> {
    ctx.db
        .tenant(ctx.company)
        .await
        .map_err(platform_db)?
        .acquire()
        .await
        .map_err(platform_db)
}

/// Khoá mã hoá secret (`INTEGRATIONS_SECRET_KEY`); thiếu hoặc sai ⇒ 503 với câu của bản Node.
fn secret_key(env: &Env) -> Result<Key, AppError> {
    load_secret_key(&|k: &str| env(k)).map_err(|e| HttpError::service_unavailable(e.0).into())
}

/// Page có phần đăng bài khi quyền `pages_manage_posts` được cấp thật VÀ người nối có task đăng nội dung trên Page.
pub fn can_post_to_page(granted: &[String], tasks: Option<&[String]>) -> bool {
    if !granted.iter().any(|g| g == "pages_manage_posts") {
        return false;
    }
    tasks.is_none_or(|t| t.iter().any(|x| x == "CREATE_CONTENT" || x == "MANAGE"))
}

/// Trạng thái token lưu cho một Page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenState {
    /// `active` | `expired` | `invalid`.
    pub status: &'static str,
    pub expires_at: Option<DateTime<Utc>>,
    pub data_access_expires_at: Option<DateTime<Utc>>,
}

fn to_date(s: Option<i64>) -> Option<DateTime<Utc>> {
    s.filter(|v| *v != 0).and_then(|v| DateTime::from_timestamp(v, 0))
}

/// `debug_token` ⇒ trạng thái lưu. `expires_at` = 0 hoặc thiếu: không hết hạn (page token dài hạn).
pub fn token_state_from_debug(d: &TokenDebug, now_ms: i64) -> TokenState {
    let expires_at = to_date(d.expires_at);
    let data_access_expires_at = to_date(d.data_access_expires_at);
    if !d.is_valid {
        return TokenState {
            status: "invalid",
            expires_at,
            data_access_expires_at,
        };
    }
    let gone = |t: Option<DateTime<Utc>>| t.is_some_and(|t| t.timestamp_millis() <= now_ms);
    let status = if gone(expires_at) || gone(data_access_expires_at) {
        "expired"
    } else {
        "active"
    };
    TokenState {
        status,
        expires_at,
        data_access_expires_at,
    }
}

const CHECK_FAILED: &str = "Không kiểm tra được token với Facebook, thử lại sau.";

/// Một Page trả cho giao diện: KHÔNG có `token_enc`; thứ tự khoá như `toPageView` của bản Node.
#[derive(Debug, Clone, Serialize)]
pub struct PageView {
    pub id: i32,
    pub page_id: String,
    pub name: String,
    pub token_status: String,
    pub token_checked_at: Option<Timestamp>,
    pub token_expires_at: Option<Timestamp>,
    pub data_access_expires_at: Option<Timestamp>,
    pub subscribed: bool,
    pub default_assignee_id: i32,
    pub contact_source_id: i32,
    pub project_id: Option<i32>,
    pub is_active: bool,
    pub connected_by: i32,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    /// `on` (đang dùng) | `removed` (người dùng đã gỡ) | `null` (chưa nối phần đăng bài).
    pub posting: Option<&'static str>,
    /// Đã ngắt: tắt và không còn token.
    pub disconnected: bool,
}

pub fn to_page_view(p: FacebookPage, posting: Option<&'static str>) -> PageView {
    let disconnected = !p.is_active && p.token_enc.is_empty();
    PageView {
        id: p.id,
        page_id: p.page_id,
        name: p.name,
        token_status: p.token_status,
        token_checked_at: p.token_checked_at,
        token_expires_at: p.token_expires_at,
        data_access_expires_at: p.data_access_expires_at,
        subscribed: p.subscribed,
        default_assignee_id: p.default_assignee_id,
        contact_source_id: p.contact_source_id,
        project_id: p.project_id,
        is_active: p.is_active,
        connected_by: p.connected_by,
        created_at: p.created_at,
        updated_at: p.updated_at,
        posting,
        disconnected,
    }
}

/// Body `PATCH /facebook/pages/:id` (`UpdateFacebookPageDto`) đã kiểm. Dựng bằng [`UpdatePage::from_json`], vì thông điệp lỗi
/// phải là của class-validator chứ không phải của serde.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdatePage {
    pub default_assignee_id: Option<i32>,
    pub contact_source_id: Option<i32>,
    pub is_active: Option<bool>,
}

impl UpdatePage {
    /// `default_assignee_id`/`contact_source_id` (`@ValidateIf(v !== undefined) @IsInt()`): có khoá thì PHẢI là số nguyên trong
    /// `int4` (`null`, chuỗi, số lẻ, số ngoài khoảng ⇒ 400, không để DB báo tràn hay lưu NULL); `is_active`
    /// (`@IsOptional() @IsBoolean()`): `null` như vắng, còn lại phải là boolean. Báo đủ lỗi theo thứ tự thuộc tính.
    pub fn from_json(v: &Value) -> Result<Self, HttpError> {
        let Some(o) = v.as_object() else {
            return Err(HttpError::validation(vec!["body must be an object".to_owned()]));
        };
        let mut e = Vec::new();
        for k in o.keys() {
            if !["default_assignee_id", "contact_source_id", "is_active"].contains(&k.as_str()) {
                e.push(format!("property {k} should not exist"));
            }
        }
        let mut int = |name: &str| -> Option<i32> {
            let raw = o.get(name)?;
            let n = raw.as_i64().and_then(|n| i32::try_from(n).ok());
            if n.is_none() {
                e.push(format!("{name} must be an integer number"));
            }
            n
        };
        let assignee = int("default_assignee_id");
        let source = int("contact_source_id");
        let active = match o.get("is_active") {
            None | Some(Value::Null) => None,
            Some(Value::Bool(b)) => Some(*b),
            Some(_) => {
                e.push("is_active must be a boolean value".to_owned());
                None
            }
        };
        if e.is_empty() {
            Ok(Self {
                default_assignee_id: assignee,
                contact_source_id: source,
                is_active: active,
            })
        } else {
            Err(HttpError::validation(e))
        }
    }
}

/// `GET /facebook/status`: cấu hình đã đủ chưa (không lộ giá trị bí mật).
#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub configured: bool,
    pub app_id_set: bool,
    pub app_secret_set: bool,
    pub base_url_set: bool,
    pub verify_token_set: bool,
    pub secret_key_configured: bool,
    pub graph_version: String,
    pub webhook_url: Option<String>,
    pub oauth_redirect_uri: Option<String>,
    pub scopes: Vec<String>,
    pub comment_automation: bool,
    /// Đang dùng Facebook Login for Business (`FACEBOOK_LOGIN_CONFIG_ID` có giá trị).
    pub login_for_business: bool,
}

pub fn status(env: &Env) -> Status {
    let c = load_facebook_config(env);
    Status {
        configured: is_facebook_configured(&c),
        app_id_set: !c.app_id.is_empty(),
        app_secret_set: !c.app_secret.is_empty(),
        base_url_set: c.base_url.is_some(),
        verify_token_set: !c.verify_token.is_empty(),
        secret_key_configured: secret_key(env).is_ok(),
        webhook_url: c.base_url.as_ref().map(|b| format!("{b}/api/v1/facebook/webhook")),
        oauth_redirect_uri: c.base_url.as_ref().map(|_| oauth_redirect_uri(&c)),
        graph_version: c.graph_version,
        scopes: connect_scopes(env),
        comment_automation: comment_automation_enabled(env),
        login_for_business: login_config_id(env).is_some(),
    }
}

/// `POST /facebook/connect-url`: URL hộp thoại đăng nhập Facebook kèm `state` ký cho người bấm. Chưa cấu hình ⇒ 503.
pub async fn connect_url(ctx: &Ctx<'_>, actor_user_id: i32, now_ms: i64) -> Result<serde_json::Value, AppError> {
    let c = load_facebook_config(ctx.env);
    if !is_facebook_configured(&c) {
        return Err(HttpError::service_unavailable(
            "Chưa cấu hình FACEBOOK_APP_ID / FACEBOOK_APP_SECRET / INTEGRATIONS_PUBLIC_BASE_URL trên máy chủ.",
        )
        .into());
    }
    secret_key(ctx.env)?;
    let secret = jwt_secret(ctx.env).map_err(|e| HttpError::new(500, e.to_string()))?;
    let claim = Some(ctx.company.id());
    let state = sign_state(&secret, actor_user_id, claim, now_ms);
    // Nhiều công ty: callback công khai chọn công ty theo `state`.
    ctx.platform
        .remember_oauth_state(&state, ctx.company)
        .await
        .map_err(platform_db)?;
    let mut query = vec![
        ("client_id".to_owned(), c.app_id.clone()),
        ("redirect_uri".to_owned(), oauth_redirect_uri(&c)),
        ("state".to_owned(), state),
    ];
    query.extend(dialog_auth_params(ctx.env, &connect_scopes(ctx.env)));
    Ok(
        serde_json::json!({ "url": format!("https://www.facebook.com/{}/dialog/oauth?{}", c.graph_version, form_encode(&query)) }),
    )
}

/// Nguồn khách mặc định cho Page mới: option `contact_source` đang bật, ưu tiên nhãn chứa "facebook" hoặc "fb".
async fn default_source_id(conn: &mut PgConnection) -> Result<i32, AppError> {
    let opts: Vec<(i32, String)> = sqlx::query_as(
        "SELECT id, label FROM setting_options WHERE group_key = 'contact_source' AND is_active ORDER BY id ASC",
    )
    .fetch_all(conn)
    .await
    .map_err(db)?;
    let pick = opts.iter().find(|(_, l)| {
        let l = l.to_lowercase();
        l.contains("facebook") || l.contains("fb")
    });
    pick.or(opts.first()).map(|(id, _)| *id).ok_or_else(|| {
        HttpError::bad_request(
            "Chưa có nguồn khách (Cài đặt > Danh mục > Nguồn khách) — tạo một nguồn rồi kết nối lại.",
        )
        .into()
    })
}

/// Nguồn khách theo kênh (không cho chọn tay): tạo sẵn option `contact_source` nếu chưa có (idempotent),
/// luôn trả id option dù chủ công ty đã tắt/sửa nhãn. Page cũ đã chọn nguồn tay bị bỏ qua — cột `contact_source_id`
/// chỉ còn là giá trị dự phòng, để mọi khách cùng kênh mang cùng một nguồn.
pub(crate) async fn channel_source_id(conn: &mut PgConnection, value: &str, label: &str) -> Result<i32, AppError> {
    sqlx::query_scalar(
        "INSERT INTO setting_options (group_key, value, label, sort_order, is_active, is_system, updated_at) \
         VALUES ('contact_source', $1, $2, 50, true, false, now()) \
         ON CONFLICT (org_id, group_key, value) DO UPDATE SET group_key = setting_options.group_key RETURNING id",
    )
    .bind(value)
    .bind(label)
    .fetch_one(conn)
    .await
    .map_err(db)
}

fn is_conflict(e: &AppError) -> bool {
    matches!(e, AppError::Http(h) if h.status() == 409)
}

/// Câu cho Page tranh chấp hiếm (hai lần nối cùng lúc, chuyển Page bị lệch pha): nêu TÊN Page; tên công ty kia chỉ nêu khi người nối là chủ/quản trị ở đó.
pub fn taken_message(page: &str, owner_name: Option<&str>) -> String {
    match owner_name {
        Some(o) => format!(
            "Page «{page}» vừa được kết nối ở công ty «{o}» của bạn cùng lúc. Bạn bấm Kết nối lại để chuyển Page về công ty này."
        ),
        None => format!(
            "Page «{page}» vừa được kết nối ở nơi khác cùng lúc. Bạn bấm Kết nối lại để chuyển Page về công ty này."
        ),
    }
}

/// Tên công ty đang giữ Page nếu `user_id` là chủ/quản trị ở công ty đó; ngược lại `None` (không lộ).
pub async fn owner_name_if_admin(ctx: &Ctx<'_>, external_id: &str, user_id: i32) -> Option<String> {
    let owner = ctx
        .platform
        .company_for_route(RouteKind::FacebookPage, external_id)
        .await
        .ok()??;
    let ms = ctx.platform.memberships(user_id).await.ok()?;
    ms.into_iter()
        .find(|m| m.org.id() == owner && matches!(m.role.as_str(), "owner" | "admin"))
        .map(|m| m.org_name)
}

/// Câu giải thích cho một Page đã thuộc công ty khác (xem `taken_message`), tra quyền của `user_id` ở công ty kia.
pub async fn taken_page_message(ctx: &Ctx<'_>, external_id: &str, name: &str, user_id: i32) -> String {
    let owner = owner_name_if_admin(ctx, external_id, user_id).await;
    taken_message(name, owner.as_deref())
}

/// Kết quả callback OAuth.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CallbackResult {
    /// Câu giải thích cho từng Page bị bỏ qua vì đã thuộc công ty khác (đã tính trong `failed`).
    pub taken: Vec<String>,
    /// Câu cho từng Page vừa chuyển từ công ty khác sang (đã tính trong `connected`).
    pub moved: Vec<String>,
    /// Số Page đã nối (nhận tin).
    pub connected: usize,
    pub failed: usize,
    /// Số Page có phần đăng bài.
    pub posting: usize,
}

/// Xử lý callback đăng nhập. `state` sai/hết hạn/sai công ty ⇒ 400. Mỗi Page nối độc lập: một Page lỗi không chặn Page khác.
pub async fn handle_callback(ctx: &Ctx<'_>, code: &str, state: &str, now_ms: i64) -> Result<CallbackResult, AppError> {
    let secret = jwt_secret(ctx.env).map_err(|e| HttpError::new(500, e.to_string()))?;
    let Some(user_id) = verify_state(&secret, state, now_ms, true, Some(ctx.company.id())) else {
        return Err(HttpError::bad_request(
            "Phiên kết nối Facebook không hợp lệ hoặc đã hết hạn. Hãy bấm \"Kết nối\" lại.",
        )
        .into());
    };
    let c = load_facebook_config(ctx.env);
    if !is_facebook_configured(&c) {
        return Err(HttpError::service_unavailable("Chưa cấu hình Facebook App trên máy chủ.").into());
    }
    let key = secret_key(ctx.env)?;
    let source_id = default_source_id(&mut *acquire(ctx).await?).await?;
    let short = ctx
        .graph
        .exchange_code(code, &oauth_redirect_uri(&c))
        .await
        .map_err(graph_to_app)?;
    let user = ctx.graph.to_long_lived(&short).await.map_err(graph_to_app)?;
    let pages = ctx.graph.list_pages(&user).await.map_err(graph_to_app)?;
    let granted = match ctx.graph.granted_permissions(&user).await {
        Ok(g) => g,
        Err(e) => {
            tracing::warn!("Không đọc được me/permissions, bỏ qua phần đăng bài: {e}");
            Vec::new()
        }
    };
    let (mut failed, mut posting) = (0, 0);
    let mut taken: Vec<String> = Vec::new();
    let mut moved: Vec<String> = Vec::new();
    for raw in &pages {
        // Page thiếu `id`/`name`/`access_token` chỉ tính là một Page lỗi, không làm hỏng cả lần kết nối.
        let Some(p) = ConnectPage::from_graph(raw) else {
            failed += 1;
            tracing::warn!("Kết nối Page lỗi: phần tử me/accounts thiếu id, name hoặc access_token");
            continue;
        };
        // Mỗi Page nối độc lập: một Page lỗi không chặn Page khác. Phần HTTP (đăng ký webhook, kiểm token) chạy TRƯỚC khi xin
        // kết nối; phần ghi nằm trong một giao dịch, phần đăng bài trong savepoint riêng (lỗi không cuốn theo việc nối Page).
        let pre = match prepare_page(ctx, &p, now_ms).await {
            Ok(x) => x,
            Err(e) => {
                failed += 1;
                tracing::warn!("Kết nối Page {} lỗi: {e}", p.id);
                if is_conflict(&e) {
                    taken.push(taken_page_message(ctx, &p.id, &p.name, user_id).await);
                }
                continue;
            }
        };
        match write_page(ctx, &p, &pre, &granted, user_id, source_id, &key).await {
            Ok(o) => {
                posting += usize::from(o.posting);
                if let Some(m) = o.moved {
                    moved.push(m.message_for_new_owner(&p.name));
                }
            }
            Err(e) => {
                failed += 1;
                tracing::warn!("Kết nối Page {} lỗi: {e}", p.id);
                if is_conflict(&e) {
                    taken.push(taken_page_message(ctx, &p.id, &p.name, user_id).await);
                }
            }
        }
    }
    Ok(CallbackResult {
        taken,
        moved,
        connected: pages.len() - failed,
        failed,
        posting,
    })
}

/// Nhóm lý do lỗi đăng nhập Facebook, để callback công khai báo câu tiếng Việt đúng chỗ: `token` (mã hết hạn/đã dùng, code 190),
/// `permission` (thiếu quyền/không phải quản trị Page, code 10/200/283), còn lại `error`.
pub fn graph_failure_reason(code: Option<i64>) -> &'static str {
    match code {
        Some(190) => "token",
        Some(10 | 200 | 283) => "permission",
        _ => "error",
    }
}

/// Lý do (`token` / `permission` / `error`) của lỗi do `handle_callback` trả, đọc từ mã HTTP `graph_to_app` chọn
/// (401 = token, 403 = quyền, còn lại = lỗi chung).
pub fn failure_reason_of(e: &AppError) -> &'static str {
    match e {
        AppError::Http(h) if h.status() == 401 => "token",
        AppError::Http(h) if h.status() == 403 => "permission",
        _ => "error",
    }
}

/// Lỗi Graph ở bước đăng nhập ⇒ 502 với thông báo của Facebook (401 token / 403 quyền theo mã lỗi Graph; callback công khai chuyển thành `facebook=error&reason=...`).
fn graph_to_app(e: GraphApiError) -> AppError {
    let status = match graph_failure_reason(e.code) {
        "token" => 401,
        "permission" => 403,
        _ => 502,
    };
    HttpError::new(status, e.message).into()
}

/// Kết quả bước HTTP của một Page.
struct Prepared {
    subscribed: bool,
    state: Option<TokenState>,
}

/// Bước HTTP: đăng ký webhook, kiểm token.
async fn prepare_page(ctx: &Ctx<'_>, p: &ConnectPage, now_ms: i64) -> Result<Prepared, AppError> {
    // Page đang nối ở công ty khác KHÔNG bị chặn: người nối đã chứng minh là quản trị Page (OAuth) ⇒ chuyển sang công ty này
    // trong `write_page` (xem `take_over_page`). Đăng ký webhook cùng app nên dùng chung cho cả hai công ty.
    let subscribed = subscribe(ctx, &p.id, &p.access_token).await;
    let state = ctx
        .graph
        .debug_token(&p.access_token)
        .await
        .ok()
        .map(|d| token_state_from_debug(&d, now_ms));
    Ok(Prepared { subscribed, state })
}

/// Page vừa được lấy khỏi công ty khác (người kết nối sau thắng).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageMove {
    pub from_org: i32,
    /// Tên công ty cũ, chỉ có khi người nối là chủ/quản trị ở đó (không thì không lộ).
    pub from_name: Option<String>,
    /// `false` khi chỉ kênh đăng bài chuyển (hộp thư Page vẫn ở công ty cũ).
    pub inbox: bool,
}

impl PageMove {
    /// Câu báo cho người vừa nối: Page (hoặc kênh đăng bài của Page) đã chuyển từ công ty khác sang.
    pub fn message_for_new_owner(&self, page: &str) -> String {
        let what = if self.inbox {
            "Page"
        } else {
            "Kênh đăng bài của Page"
        };
        match &self.from_name {
            Some(o) => format!("{what} «{page}» đã chuyển từ công ty «{o}» của bạn sang công ty này."),
            None => format!("{what} «{page}» đã chuyển từ công ty khác sang công ty này."),
        }
    }
}

struct WriteOutcome {
    posting: bool,
    moved: Option<PageMove>,
}

async fn set_scope(conn: &mut PgConnection, org: i32, platform: bool) -> Result<(), AppError> {
    sqlx::query("SELECT set_config('app.org_id', $1, true), set_config('app.platform', $2, true)")
        .bind(org.to_string())
        .bind(if platform { "on" } else { "off" })
        .execute(conn)
        .await
        .map_err(db)?;
    Ok(())
}

/// Page `page_id` đang nối ở công ty khác `to_org` ⇒ chuyển sang `to_org` (người kết nối sau thắng; họ vừa chứng minh là quản trị
/// Page qua OAuth). PHẢI gọi trong một giao dịch đã đặt `app.org_id = to_org`; mọi bước (kể cả bên công ty cũ) cùng giao dịch đó.
///
/// - Khoá advisory theo `page_id` giữ tới commit ⇒ hai lần nối đồng thời tuần tự hoá, người sau thắng.
/// - Công ty cũ: dòng `facebook_pages` tắt + xoá token (như khi tự gỡ Page; KHÔNG huỷ đăng ký webhook vì cùng app, công ty mới cần),
///   kênh đăng bài `disabled` + bài hẹn giờ đang chờ chuyển «đã huỷ», lượt gửi hàng loạt đang chờ bị huỷ. Dữ liệu cũ (hội thoại,
///   khách, bình luận, lịch sử bài) giữ nguyên ở công ty cũ.
/// - `org_routes` chuyển sang công ty mới ⇒ webhook định tuyến về đó.
/// - Công ty cũ: dòng `audit_logs` + thông báo trong app cho chủ/quản trị; không nêu tên công ty mới trừ khi người nối cũng là
///   quản trị ở đó. Công ty mới: dòng audit + thông báo cho người nối.
///
/// `inbox = false` (chỉ nối kênh đăng bài, công ty mới không có hộp thư Page): chỉ dừng kênh đăng bài của công ty cũ, KHÔNG đổi
/// định tuyến webhook và KHÔNG tắt hộp thư của công ty cũ (nếu không tin nhắn sẽ rơi vào khoảng trống).
///
/// Trả `None` khi Page chưa thuộc ai hoặc đã thuộc `to_org` (không đổi gì).
pub async fn take_over_page(
    conn: &mut PgConnection,
    page_id: &str,
    page_name: &str,
    to_org: i32,
    user_id: i32,
    inbox: bool,
) -> Result<Option<PageMove>, AppError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("facebook_page:{page_id}"))
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    set_scope(conn, to_org, true).await?;
    // Hộp thư (webhook) theo `facebook_page`; kênh đăng bài theo `facebook_post` (công ty nối đăng bài gần nhất): hai thứ có thể ở
    // hai công ty khác nhau, nên mỗi lần nối đều dọn kênh đăng bài của MỌI công ty khác đang giữ một trong hai.
    let route_of = |kind: &'static str| {
        sqlx::query_scalar::<_, i64>("SELECT org_id FROM org_routes WHERE kind = $1 AND external_id = $2")
            .bind(kind)
            .bind(page_id)
    };
    let others = |o: Option<i64>| o.and_then(|o| i32::try_from(o).ok()).filter(|o| *o != to_org);
    let inbox_owner = others(route_of("facebook_page").fetch_optional(&mut *conn).await.map_err(db)?);
    let post_owner = others(route_of("facebook_post").fetch_optional(&mut *conn).await.map_err(db)?);
    let mut victims: Vec<i32> = inbox_owner.into_iter().chain(post_owner).collect();
    victims.dedup();
    let claim_post = |org: i32| {
        sqlx::query(
            "INSERT INTO org_routes (kind, external_id, org_id) VALUES ('facebook_post', $1, $2) \
             ON CONFLICT (kind, external_id) DO UPDATE SET org_id = EXCLUDED.org_id, created_at = now()",
        )
        .bind(page_id)
        .bind(i64::from(org))
    };
    if victims.is_empty() {
        claim_post(to_org).execute(&mut *conn).await.map_err(db)?;
        set_scope(conn, to_org, false).await?;
        return Ok(None);
    }
    // Người nối là chủ/quản trị ở công ty nào thì được biết tên công ty đó.
    let admin_of = |org: i32| {
        sqlx::query_scalar::<_, String>(
            "SELECT o.name FROM org_members m JOIN orgs o ON o.id = m.org_id \
             WHERE m.org_id = $1 AND m.user_id = $2 AND m.role IN ('owner', 'admin') AND m.removed_at IS NULL \
               AND m.status = 'active'",
        )
        .bind(i64::from(org))
        .bind(user_id)
    };
    let to_name: Option<String> = sqlx::query_scalar("SELECT name FROM orgs WHERE id = $1")
        .bind(i64::from(to_org))
        .fetch_optional(&mut *conn)
        .await
        .map_err(db)?;
    let mut victim_info: Vec<(i32, Option<String>, Vec<i32>)> = Vec::new();
    for v in &victims {
        let name: Option<String> = admin_of(*v).fetch_optional(&mut *conn).await.map_err(db)?;
        let admins: Vec<i32> = sqlx::query_scalar(
            "SELECT user_id FROM org_members WHERE org_id = $1 AND role IN ('owner', 'admin') AND removed_at IS NULL \
             AND status = 'active' ORDER BY user_id",
        )
        .bind(i64::from(*v))
        .fetch_all(&mut *conn)
        .await
        .map_err(db)?;
        victim_info.push((*v, name, admins));
    }
    if inbox && inbox_owner.is_some() {
        // Định tuyến webhook về công ty mới (trigger chỉ chạy khi đổi page_id/org_id nên phải ghi thẳng).
        sqlx::query(
            "UPDATE org_routes SET org_id = $2, created_at = now() WHERE kind = 'facebook_page' AND external_id = $1",
        )
        .bind(page_id)
        .bind(i64::from(to_org))
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    }
    claim_post(to_org).execute(&mut *conn).await.map_err(db)?;

    let mut first: Option<PageMove> = None;
    for (from, from_name, admins) in victim_info {
        // --- công ty cũ
        set_scope(conn, from, true).await?;
        let own_inbox = inbox && inbox_owner == Some(from);
        // Công ty cũ đã tự gỡ Page từ trước thì không báo «đã chuyển» (không còn gì để mất).
        let social_live: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM social_accounts WHERE network = 'facebook' AND external_id = $1 AND status <> 'disabled')",
        )
        .bind(page_id)
        .fetch_one(&mut *conn)
        .await
        .map_err(db)?;
        let mut fb_id: Option<i32> = None;
        let mut inbox_live = false;
        if own_inbox {
            let row: Option<(i32, bool)> =
                sqlx::query_as("SELECT id, (is_active OR token_enc <> '') FROM facebook_pages WHERE page_id = $1")
                    .bind(page_id)
                    .fetch_optional(&mut *conn)
                    .await
                    .map_err(db)?;
            (fb_id, inbox_live) = row.map_or((None, false), |(i, l)| (Some(i), l));
            sqlx::query(
                "UPDATE facebook_pages SET is_active = false, token_enc = '', subscribed = false, updated_at = now() \
                 WHERE page_id = $1",
            )
            .bind(page_id)
            .execute(&mut *conn)
            .await
            .map_err(db)?;
            sqlx::query(
                "UPDATE facebook_broadcast_recipients SET status = 'skipped', note = 'Page đã chuyển sang công ty khác' \
                 WHERE status = 'queued' AND broadcast_id IN (SELECT id FROM facebook_broadcasts WHERE page_id = $1 AND status IN ('scheduled', 'sending'))",
            )
            .bind(page_id)
            .execute(&mut *conn)
            .await
            .map_err(db)?;
            sqlx::query(
                "UPDATE facebook_broadcasts SET status = 'cancelled', finished_at = now(), updated_at = now() \
                 WHERE page_id = $1 AND status IN ('scheduled', 'sending')",
            )
            .bind(page_id)
            .execute(&mut *conn)
            .await
            .map_err(db)?;
        }
        let live = inbox_live || social_live;
        sqlx::query(
            "UPDATE social_post_targets SET status = 'cancelled', last_error = 'Kênh đã bị gỡ', updated_at = now() \
             WHERE status = 'queued' AND account_id IN (SELECT id FROM social_accounts WHERE network = 'facebook' AND external_id = $1)",
        )
        .bind(page_id)
        .execute(&mut *conn)
        .await
        .map_err(db)?;
        sqlx::query(
            "UPDATE social_accounts SET status = 'disabled', last_error = 'transferred_out', access_token_enc = '', refresh_token_enc = NULL, \
             updated_at = now() WHERE network = 'facebook' AND external_id = $1 AND status <> 'disabled'",
        )
        .bind(page_id)
        .execute(&mut *conn)
        .await
        .map_err(db)?;
        // Tên công ty mới chỉ lộ cho công ty cũ khi người nối cũng là quản trị ở công ty cũ.
        let revealed = from_name.is_some();
        let shown_to = to_name.as_deref().filter(|_| revealed);
        if live {
            let meta = serde_json::json!({
                "page_id": page_id,
                "page_name": page_name,
                "reason": "page_admin_connected_elsewhere",
                "inbox": own_inbox,
                "to_org_name": shown_to,
            });
            sqlx::query(
                "INSERT INTO audit_logs (user_id, action, resource, resource_id, metadata) VALUES ($1, 'transfer_out', 'facebook_pages', $2, $3::text::jsonb)",
            )
            .bind(if revealed { Some(user_id) } else { None })
            .bind(fb_id)
            .bind(meta.to_string())
            .execute(&mut *conn)
            .await
            .map_err(db)?;
            let (what, gone) = if own_inbox {
                ("Page", "Page")
            } else {
                ("Kênh đăng bài của Page", "kênh đăng bài")
            };
            let body = match shown_to {
                Some(n) => format!(
                    "{what} «{page_name}» đã được kết nối sang công ty «{n}» bởi quản trị viên của Page; Trinity đã gỡ {gone} khỏi công ty này."
                ),
                None => format!(
                    "{what} «{page_name}» đã được kết nối sang một công ty khác bởi quản trị viên của Page; Trinity đã gỡ {gone} khỏi công ty này."
                ),
            };
            for a in &admins {
                notify(
                    conn,
                    *a,
                    "facebook.page.transferred_out",
                    "Page Facebook đã chuyển sang công ty khác",
                    &body,
                )
                .await?;
            }
        }
        if first.is_none() && (live || own_inbox) {
            first = Some(PageMove {
                from_org: from,
                from_name,
                inbox: own_inbox,
            });
        }
    }
    let Some(mv) = first else {
        set_scope(conn, to_org, false).await?;
        return Ok(None);
    };

    // --- công ty mới
    set_scope(conn, to_org, true).await?;
    let meta = serde_json::json!({
        "page_id": page_id,
        "page_name": page_name,
        "from_org_name": mv.from_name,
        "inbox": mv.inbox,
    });
    sqlx::query(
        "INSERT INTO audit_logs (user_id, action, resource, metadata) VALUES ($1, 'transfer_in', 'facebook_pages', $2::text::jsonb)",
    )
    .bind(user_id)
    .bind(meta.to_string())
    .execute(&mut *conn)
    .await
    .map_err(db)?;
    notify(
        conn,
        user_id,
        "facebook.page.transferred_in",
        "Đã kết nối Page Facebook",
        &mv.message_for_new_owner(page_name),
    )
    .await?;
    set_scope(conn, to_org, false).await?;
    Ok(Some(mv))
}

async fn notify(conn: &mut PgConnection, user: i32, event: &str, title: &str, body: &str) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO notification_logs (recipient_id, event_type, channel, title, body, status, sent_at, action_url) \
         VALUES ($1, $2, 'in_app', $3, $4, 'sent', now(), '/settings?tab=integrations')",
    )
    .bind(user)
    .bind(event)
    .bind(title)
    .bind(body)
    .execute(conn)
    .await
    .map_err(db)?;
    Ok(())
}

/// Bước ghi: nối Page rồi (savepoint riêng) phần đăng bài.
async fn write_page(
    ctx: &Ctx<'_>,
    p: &ConnectPage,
    pre: &Prepared,
    granted: &[String],
    user_id: i32,
    source_id: i32,
    key: &Key,
) -> Result<WriteOutcome, AppError> {
    let mut conn = acquire(ctx).await?;
    let mut tx = sqlx::Acquire::begin(&mut *conn).await.map_err(db)?;
    // Page đang ở công ty khác ⇒ chuyển sang công ty này, cùng giao dịch với việc nối (khoá theo page_id giữ tới commit).
    let moved = take_over_page(&mut tx, &p.id, &p.name, ctx.company.id(), user_id, true).await?;
    upsert_page(&mut tx, p, pre, user_id, source_id, key).await?;
    let posting = {
        let mut sp = sqlx::Acquire::begin(&mut *tx).await.map_err(db)?;
        match save_social_account(&mut sp, p, granted, user_id, key).await {
            Ok(v) => {
                sp.commit().await.map_err(db)?;
                v
            }
            Err(_) => {
                tracing::warn!("Lưu phần đăng bài của Page {} lỗi", p.id);
                let _ = sp.rollback().await;
                false
            }
        }
    };
    tx.commit().await.map_err(db)?;
    Ok(WriteOutcome { posting, moved })
}

async fn upsert_page(
    conn: &mut PgConnection,
    p: &ConnectPage,
    pre: &Prepared,
    user_id: i32,
    source_id: i32,
    key: &Key,
) -> Result<(), AppError> {
    let state = pre.state.as_ref();
    // Nhánh update: Page người dùng chỉ TẮT (còn token) giữ nguyên tắt; Page đã GỠ (hết token) mà khách chọn lại ở hộp thoại thì tự bật.
    // Page đã XOÁ khỏi danh sách (`archived_at`, `purge`) mà chọn lại thì hiện lại như mới nối.
    sqlx::query(
        "INSERT INTO facebook_pages (page_id, name, token_enc, subscribed, token_status, token_checked_at, token_expires_at, \
         data_access_expires_at, is_active, default_assignee_id, contact_source_id, connected_by, updated_at) \
         VALUES ($1, $2, $3, $4, $5, now(), $6, $7, true, $8, $9, $8, now()) \
         ON CONFLICT (org_id, page_id) DO UPDATE SET name = EXCLUDED.name, token_enc = EXCLUDED.token_enc, subscribed = EXCLUDED.subscribed, \
         token_status = EXCLUDED.token_status, token_checked_at = EXCLUDED.token_checked_at, \
         token_expires_at = EXCLUDED.token_expires_at, data_access_expires_at = EXCLUDED.data_access_expires_at, \
         is_active = facebook_pages.is_active OR facebook_pages.token_enc = '', archived_at = NULL, updated_at = now()",
    )
    .bind(&p.id)
    .bind(utf16_prefix(&p.name, 200))
    .bind(encrypt_secret(&p.access_token, key))
    .bind(pre.subscribed)
    .bind(state.map_or("unknown", |s| s.status))
    .bind(state.and_then(|s| s.expires_at))
    .bind(state.and_then(|s| s.data_access_expires_at))
    .bind(user_id)
    .bind(source_id)
    .execute(conn)
    .await
    .map_err(|e| match conflict_from_trigger(&e) {
        Some(m) => HttpError::conflict(m).into(),
        None => db(e),
    })?;
    Ok(())
}

/// Phần đăng bài (Đăng đa kênh) của cùng Page, cùng lần nối. Kênh đã `disabled` (người dùng gỡ) thì chỉ làm mới token và tên,
/// giữ `disabled`. Trả `true` nếu Page có phần đăng bài sau lần nối này.
async fn save_social_account(
    conn: &mut PgConnection,
    p: &ConnectPage,
    granted: &[String],
    user_id: i32,
    key: &Key,
) -> Result<bool, AppError> {
    if !can_post_to_page(granted, p.tasks.as_deref()) {
        return Ok(false);
    }
    let existing: Option<(i32, String, Option<String>)> = sqlx::query_as(
        "SELECT id, status, last_error FROM social_accounts WHERE network = 'facebook' AND external_id = $1",
    )
    .bind(&p.id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(db)?;
    let scopes = FACEBOOK_SOCIAL_SCOPES
        .iter()
        .filter(|x| granted.iter().any(|g| g == *x))
        .copied()
        .collect::<Vec<_>>()
        .join(" ");
    let name = utf16_prefix(&p.name, 200);
    let token = encrypt_secret(&p.access_token, key);
    match existing {
        None => {
            sqlx::query(
                "INSERT INTO social_accounts (network, external_id, name, avatar_url, access_token_enc, refresh_token_enc, token_expires_at, \
                 scopes, connected_by, status, last_error, updated_at) VALUES ('facebook', $1, $2, $3, $4, NULL, NULL, $5, $6, 'active', NULL, now())",
            )
            .bind(&p.id)
            .bind(&name)
            .bind(p.picture.as_deref())
            .bind(&token)
            .bind(&scopes)
            .bind(user_id)
            .execute(conn)
            .await
            .map_err(db)?;
            Ok(true)
        }
        Some((id, status, last_error)) => {
            // Kênh do người dùng tự gỡ giữ nguyên tắt; kênh bị lấy đi vì Page chuyển công ty thì bật lại khi nối lại.
            let keep = status == "disabled" && last_error.as_deref() != Some("transferred_out");
            sqlx::query(
                "UPDATE social_accounts SET name = $2, avatar_url = $3, access_token_enc = $4, refresh_token_enc = NULL, \
                 token_expires_at = NULL, scopes = $5, connected_by = $6, \
                 status = CASE WHEN $7 THEN status ELSE 'active' END, last_error = CASE WHEN $7 THEN last_error ELSE NULL END, \
                 updated_at = now() WHERE id = $1",
            )
            .bind(id)
            .bind(&name)
            .bind(p.picture.as_deref())
            .bind(&token)
            .bind(&scopes)
            .bind(user_id)
            .bind(keep)
            .execute(conn)
            .await
            .map_err(db)?;
            Ok(!keep)
        }
    }
}

/// Trạng thái phần đăng bài theo `social_accounts`: `on`, `removed` hoặc không có.
async fn posting_map(
    conn: &mut PgConnection,
    page_ids: &[String],
) -> Result<std::collections::HashMap<String, &'static str>, AppError> {
    if page_ids.is_empty() {
        return Ok(std::collections::HashMap::new());
    }
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT external_id, status FROM social_accounts WHERE network = 'facebook' AND external_id = ANY($1)",
    )
    .bind(page_ids)
    .fetch_all(conn)
    .await
    .map_err(db)?;
    Ok(rows
        .into_iter()
        .map(|(id, s)| (id, if s == "disabled" { "removed" } else { "on" }))
        .collect())
}

const PAGE_COLS: &str = "id, page_id, name, token_enc, token_status, token_checked_at, token_expires_at, data_access_expires_at, subscribed, \
                         default_assignee_id, contact_source_id, project_id, is_active, connected_by, created_at, updated_at, archived_at";

async fn view_of(conn: &mut PgConnection, row: FacebookPage) -> Result<PageView, AppError> {
    let posting = posting_map(conn, std::slice::from_ref(&row.page_id))
        .await?
        .get(&row.page_id)
        .copied();
    Ok(to_page_view(row, posting))
}

/// `GET /facebook/pages` ⇒ `{ data }`: theo `id`, không lộ token; Page đã xoá khỏi danh sách (`archived_at`) không hiện.
pub async fn list(conn: &mut PgConnection) -> Result<Vec<PageView>, AppError> {
    let rows = sqlx::query_as::<_, FacebookPage>(sqlx::AssertSqlSafe(format!(
        "SELECT {PAGE_COLS} FROM facebook_pages WHERE archived_at IS NULL ORDER BY id ASC"
    )))
    .fetch_all(&mut *conn)
    .await
    .map_err(db)?;
    let ids: Vec<String> = rows.iter().map(|r| r.page_id.clone()).collect();
    let posting = posting_map(conn, &ids).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let p = posting.get(&r.page_id).copied();
            to_page_view(r, p)
        })
        .collect())
}

async fn find(conn: &mut PgConnection, id: i32) -> Result<FacebookPage, AppError> {
    sqlx::query_as::<_, FacebookPage>(sqlx::AssertSqlSafe(format!(
        "SELECT {PAGE_COLS} FROM facebook_pages WHERE id = $1 AND archived_at IS NULL"
    )))
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(db)?
    .ok_or_else(|| HttpError::not_found("Không tìm thấy Fanpage").into())
}

/// Người nhận phải là thành viên đang hoạt động của tổ chức (mọi thành viên gán được cho mọi người).
async fn assert_assignable(conn: &mut PgConnection, assignee: i32) -> Result<(), AppError> {
    let u: Option<(String, Option<DateTime<Utc>>)> =
        sqlx::query_as("SELECT status, deleted_at FROM org_users WHERE id = $1")
            .bind(assignee)
            .fetch_optional(conn)
            .await
            .map_err(db)?;
    if !u.is_some_and(|(s, d)| s == "active" && d.is_none()) {
        return Err(HttpError::bad_request("Người nhận không tồn tại hoặc không còn hoạt động").into());
    }
    Ok(())
}

/// `PATCH /facebook/pages/:id`.
pub async fn update(
    conn: &mut PgConnection,
    id: i32,
    input: &UpdatePage,
    _actor_user_id: i32,
) -> Result<PageView, AppError> {
    let current = find(&mut *conn, id).await?;
    if input.is_active == Some(true) && current.token_enc.is_empty() {
        return Err(HttpError::bad_request("Kết nối lại Facebook để bật lại Page này").into());
    }
    let (assignee, source) = (input.default_assignee_id, input.contact_source_id);
    if let Some(a) = assignee {
        assert_assignable(&mut *conn, a).await?;
    }
    if let Some(s) = source {
        let o: Option<(String, bool)> =
            sqlx::query_as("SELECT group_key, is_active FROM setting_options WHERE id = $1")
                .bind(s)
                .fetch_optional(&mut *conn)
                .await
                .map_err(db)?;
        if !o.is_some_and(|(g, a)| g == "contact_source" && a) {
            return Err(HttpError::bad_request("Nguồn khách không hợp lệ hoặc đang tắt").into());
        }
    }
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("UPDATE facebook_pages SET updated_at = now()");
    if let Some(a) = assignee {
        qb.push(", default_assignee_id = ").push_bind(a);
    }
    if let Some(s) = source {
        qb.push(", contact_source_id = ").push_bind(s);
    }
    if let Some(a) = input.is_active {
        qb.push(", is_active = ").push_bind(a);
    }
    qb.push(" WHERE id = ")
        .push_bind(id)
        .push(format!(" RETURNING {PAGE_COLS}"));
    let row = qb
        .build_query_as::<FacebookPage>()
        .fetch_one(&mut *conn)
        .await
        .map_err(db)?;
    view_of(conn, row).await
}

/// `DELETE /facebook/pages/:id`: huỷ đăng ký webhook (best-effort), xoá token, tắt Page. Giữ dòng (nối lại không tự bật lại
/// Page đã gỡ; hội thoại cũ vẫn có tên Page).
pub async fn disconnect(ctx: &Ctx<'_>, id: i32) -> Result<(), AppError> {
    let p = find(&mut *acquire(ctx).await?, id).await?;
    if !p.token_enc.is_empty() {
        let token = secret_key(ctx.env)
            .ok()
            .and_then(|k| decrypt_secret(&p.token_enc, &k).ok());
        match token {
            Some(t) => {
                if let Err(e) = ctx.graph.unsubscribe_page(&p.page_id, &t).await {
                    tracing::warn!("Huỷ đăng ký webhook Page {}: {e}", p.page_id);
                }
            }
            None => tracing::warn!("Huỷ đăng ký webhook Page {}: không giải mã được token", p.page_id),
        }
    }
    sqlx::query("UPDATE facebook_pages SET is_active = false, token_enc = '', subscribed = false, updated_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *acquire(ctx).await?)
        .await
        .map_err(db)?;
    Ok(())
}

/// Câu 409 khi xoá Page còn đang dùng (chưa gỡ, hoặc mới tắt mà còn token).
pub const PURGE_IN_USE: &str = "Fanpage còn đang dùng — bấm «Gỡ Fanpage» trước rồi mới xoá được.";

/// Kết quả `POST /facebook/pages/:id/purge`: số cấu hình riêng của Page đã xoá (bài đã gửi, khách, hội thoại giữ nguyên).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct PurgeResult {
    pub id: i32,
    pub page_id: String,
    pub comment_rules: u64,
    pub flows: u64,
    pub chat_links: u64,
    pub broadcast_drafts: u64,
    pub broadcasts_cancelled: u64,
}

/// `POST /facebook/pages/:id/purge`: xoá Page ĐÃ GỠ khỏi danh sách (dọn rác). Chỉ Page đã gỡ (tắt và hết token); còn đang
/// dùng ⇒ 409 [`PURGE_IN_USE`]. Một giao dịch:
/// - XOÁ cấu hình chỉ thuộc Page này: luật bình luận gắn đúng Page (luật «mọi Page» giữ), kịch bản + lượt chạy của chúng, link mở
///   chat (hội thoại đã vào qua link bỏ gắn link như khi xoá link), lượt gửi hàng loạt còn nháp; lượt đang chờ/đang gửi ⇒ huỷ.
/// - GIỮ khách hàng, hội thoại, tin nhắn, bình luận, phiếu lead, lượt gửi đã xong và phần đăng bài (`social_accounts`).
/// - Dòng Page KHÔNG bị DELETE mà ẩn (`archived_at`, migration 0041): tên Page còn được đọc bằng join mềm ở nhãn nguồn khách,
///   báo cáo khách theo Page và Hộp thư cũ. Chọn lại Page ở hộp thoại Facebook thì hiện lại (upsert đặt `archived_at = NULL`).
pub async fn purge(pool: &Db, company: CompanyRef, id: i32, actor_user_id: i32) -> Result<PurgeResult, AppError> {
    let mut tx = pool
        .tenant(company)
        .await
        .map_err(platform_db)?
        .begin()
        .await
        .map_err(platform_db)?;
    // Khoá dòng rồi mới xét: nối lại cùng lúc thì một trong hai chờ, không xoá nhầm Page vừa có token mới.
    let row: Option<(String, String, bool, bool)> = sqlx::query_as(
        "SELECT page_id, name, is_active, token_enc <> '' FROM facebook_pages WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db)?;
    let Some((page_id, name, active, has_token)) = row else {
        return Err(HttpError::not_found("Không tìm thấy Fanpage").into());
    };
    if active || has_token {
        return Err(HttpError::conflict(PURGE_IN_USE).into());
    }
    let mut out = PurgeResult {
        id,
        page_id: page_id.clone(),
        ..PurgeResult::default()
    };
    let run = |sql: &'static str| sqlx::query(sql).bind(page_id.clone());
    out.comment_rules = run("DELETE FROM facebook_comment_rules WHERE page_id = $1")
        .execute(&mut *tx)
        .await
        .map_err(db)?
        .rows_affected();
    run("DELETE FROM facebook_flow_runs WHERE flow_id IN (SELECT id FROM facebook_flows WHERE page_id = $1)")
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    out.flows = run("DELETE FROM facebook_flows WHERE page_id = $1")
        .execute(&mut *tx)
        .await
        .map_err(db)?
        .rows_affected();
    out.chat_links = run("WITH c AS (UPDATE facebook_conversations SET entry_link_id = NULL \
                     WHERE entry_link_id IN (SELECT id FROM facebook_chat_links WHERE page_id = $1)) \
         DELETE FROM facebook_chat_links WHERE page_id = $1")
    .execute(&mut *tx)
    .await
    .map_err(db)?
    .rows_affected();
    run(
        "UPDATE facebook_broadcast_recipients SET status = 'skipped', note = 'Fanpage đã bị xoá khỏi Trinity' \
         WHERE status = 'queued' AND broadcast_id IN \
               (SELECT id FROM facebook_broadcasts WHERE page_id = $1 AND status IN ('scheduled', 'sending'))",
    )
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    out.broadcasts_cancelled = run(
        "UPDATE facebook_broadcasts SET status = 'cancelled', finished_at = now(), updated_at = now() \
         WHERE page_id = $1 AND status IN ('scheduled', 'sending')",
    )
    .execute(&mut *tx)
    .await
    .map_err(db)?
    .rows_affected();
    run("DELETE FROM facebook_broadcast_recipients \
         WHERE broadcast_id IN (SELECT id FROM facebook_broadcasts WHERE page_id = $1 AND status = 'draft')")
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    out.broadcast_drafts = run("DELETE FROM facebook_broadcasts WHERE page_id = $1 AND status = 'draft'")
        .execute(&mut *tx)
        .await
        .map_err(db)?
        .rows_affected();
    sqlx::query("UPDATE facebook_pages SET archived_at = now(), updated_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    let meta = serde_json::json!({
        "page_id": page_id,
        "page_name": name,
        "comment_rules": out.comment_rules,
        "flows": out.flows,
        "chat_links": out.chat_links,
        "broadcast_drafts": out.broadcast_drafts,
        "broadcasts_cancelled": out.broadcasts_cancelled,
    });
    sqlx::query(
        "INSERT INTO audit_logs (user_id, action, resource, resource_id, metadata) VALUES ($1, 'purge', 'facebook_pages', $2, $3::text::jsonb)",
    )
    .bind(actor_user_id)
    .bind(id)
    .bind(meta.to_string())
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    tx.commit().await.map_err(platform_db)?;
    Ok(out)
}

/// Đăng ký Page nhận webhook; thành công thì bật nút "Bắt đầu" (lỗi bật nút chỉ ghi log, không làm hỏng kết nối).
async fn subscribe(ctx: &Ctx<'_>, page_id: &str, token: &str) -> bool {
    let ok = subscribe_fields(ctx, page_id, token).await;
    if ok && let Err(e) = ctx.graph.ensure_get_started(token).await {
        tracing::warn!("Page {page_id}: không bật được nút \"Bắt đầu\": {e}");
    }
    ok
}

/// Có thêm `feed` (bình luận) mà Facebook từ chối (app/token chưa có quyền) ⇒ đăng ký lại bộ cũ, vì Facebook từ chối CẢ lệnh
/// khi có một trường không hợp lệ và Page sẽ mất luôn tin nhắn.
async fn subscribe_fields(ctx: &Ctx<'_>, page_id: &str, token: &str) -> bool {
    let fields = subscribed_fields(ctx.env);
    match ctx.graph.subscribe_page(page_id, token, &fields).await {
        Ok(()) => return true,
        Err(e) => tracing::warn!(
            "Đăng ký webhook Page {page_id} ({}) lỗi (cần pages_manage_metadata): {e}",
            fields.join(",")
        ),
    }
    if fields.len() == SUBSCRIBED_FIELDS.len() {
        return false;
    }
    let base: Vec<String> = SUBSCRIBED_FIELDS.iter().map(|s| (*s).to_owned()).collect();
    match ctx.graph.subscribe_page(page_id, token, &base).await {
        Ok(()) => {
            tracing::warn!(
                "Page {page_id}: chỉ nhận tin nhắn, chưa nhận bình luận (app/token chưa có quyền đọc bình luận)"
            );
            true
        }
        Err(e) => {
            tracing::warn!("Đăng ký webhook Page {page_id} lỗi: {e}");
            false
        }
    }
}

/// `POST /facebook/pages/:id/check`: kiểm hạn/hiệu lực token ngay; token còn sống thì đăng ký lại webhook với đủ trường hiện
/// hành (Page nối từ trước cũng nhận trường mới). Lỗi 190 ⇒ `invalid`; lỗi Graph khác ⇒ 503.
pub async fn check_token(ctx: &Ctx<'_>, id: i32, now_ms: i64) -> Result<PageView, AppError> {
    let p = find(&mut *acquire(ctx).await?, id).await?;
    if p.token_enc.is_empty() {
        return Err(HttpError::bad_request("Page đã ngắt — kết nối lại Facebook để dùng").into());
    }
    let key = secret_key(ctx.env)?;
    // Không giải mã được token đã lưu (khoá đổi, dữ liệu hỏng) cũng là "không kiểm tra được": 503 như lỗi Graph tạm thời.
    let token = decrypt_secret(&p.token_enc, &key).map_err(|_| HttpError::service_unavailable(CHECK_FAILED))?;
    let mut subscribed_now = false;
    let state = match ctx.graph.debug_token(&token).await {
        Ok(d) => {
            let s = token_state_from_debug(&d, now_ms);
            if s.status == "active" {
                subscribed_now = subscribe(ctx, &p.page_id, &token).await;
            }
            Some(s)
        }
        Err(e) if e.is_token_error() => None,
        Err(_) => {
            return Err(HttpError::service_unavailable(CHECK_FAILED).into());
        }
    };
    let mut qb: QueryBuilder<Postgres> =
        QueryBuilder::new("UPDATE facebook_pages SET token_checked_at = now(), updated_at = now()");
    match &state {
        Some(s) => {
            qb.push(", token_status = ").push_bind(s.status);
            qb.push(", token_expires_at = ").push_bind(s.expires_at);
            qb.push(", data_access_expires_at = ")
                .push_bind(s.data_access_expires_at);
            if subscribed_now {
                qb.push(", subscribed = true");
            }
        }
        None => {
            qb.push(", token_status = 'invalid'");
        }
    }
    qb.push(" WHERE id = ")
        .push_bind(id)
        .push(format!(" RETURNING {PAGE_COLS}"));
    let mut conn = acquire(ctx).await?;
    let row = qb
        .build_query_as::<FacebookPage>()
        .fetch_one(&mut *conn)
        .await
        .map_err(db)?;
    view_of(&mut conn, row).await
}

/// Page còn bật và có token ⇒ giải mã token; ngược lại `None`.
fn unlock(page: Option<FacebookPage>, env: &Env) -> Result<Option<(FacebookPage, String)>, AppError> {
    let Some(page) = page.filter(|p| p.is_active && !p.token_enc.is_empty()) else {
        return Ok(None);
    };
    let token = decrypt_secret(&page.token_enc, &secret_key(env)?).map_err(|e| HttpError::service_unavailable(e.0))?;
    Ok(Some((page, token)))
}

/// Page và token giải mã cho nội bộ (gửi tin, lấy lead). Page tắt hoặc không có ⇒ `None`.
pub async fn active_page_with_token(
    conn: &mut PgConnection,
    env: &Env,
    page_id: &str,
) -> Result<Option<(FacebookPage, String)>, AppError> {
    let page = sqlx::query_as::<_, FacebookPage>(sqlx::AssertSqlSafe(format!(
        "SELECT {PAGE_COLS} FROM facebook_pages WHERE page_id = $1"
    )))
    .bind(page_id)
    .fetch_optional(conn)
    .await
    .map_err(db)?;
    unlock(page, env)
}

/// Như [`active_page_with_token`] nhưng theo id trong DB (route REST): không có Page ⇒ 404; Page ngắt/tắt ⇒ 400.
pub async fn active_token_by_id(
    conn: &mut PgConnection,
    env: &Env,
    id: i32,
) -> Result<(FacebookPage, String), AppError> {
    let page = find(conn, id).await?;
    unlock(Some(page), env)?.ok_or_else(|| HttpError::bad_request("Fanpage chưa kết nối hoặc đã tắt").into())
}

/// Graph trả lỗi token (190) ⇒ đánh dấu Page để giao diện báo "cần kết nối lại".
pub async fn mark_token_invalid(conn: &mut PgConnection, page_id: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE facebook_pages SET token_status = 'invalid', token_checked_at = now() WHERE page_id = $1")
        .bind(page_id)
        .execute(conn)
        .await
        .map_err(db)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trang_thai_token() {
        let now = 1_800_000_000_000_i64;
        let d = |valid, e, da| TokenDebug {
            is_valid: valid,
            expires_at: e,
            data_access_expires_at: da,
        };
        assert_eq!(
            token_state_from_debug(&d(true, Some(0), None), now).status,
            "active",
            "0 = không hết hạn"
        );
        assert_eq!(token_state_from_debug(&d(true, None, None), now).status, "active");
        assert_eq!(
            token_state_from_debug(&d(true, Some(1_800_000_001), None), now).status,
            "active"
        );
        assert_eq!(
            token_state_from_debug(&d(true, Some(1_800_000_000), None), now).status,
            "expired",
            "đúng lúc hết hạn"
        );
        assert_eq!(
            token_state_from_debug(&d(true, Some(0), Some(1_700_000_000)), now).status,
            "expired",
            "quyền dữ liệu hết hạn"
        );
        let s = token_state_from_debug(&d(false, Some(1_900_000_000), None), now);
        assert_eq!(
            (s.status, s.expires_at.map(|t| t.timestamp())),
            ("invalid", Some(1_900_000_000))
        );
        assert!(
            token_state_from_debug(&d(true, Some(0), None), now)
                .expires_at
                .is_none()
        );
    }

    #[test]
    fn quyen_dang_bai() {
        let g = |xs: &[&str]| xs.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert!(!can_post_to_page(&g(&["pages_show_list"]), None));
        assert!(can_post_to_page(&g(&["pages_manage_posts"]), None));
        assert!(can_post_to_page(&g(&["pages_manage_posts"]), Some(&g(&["MANAGE"]))));
        assert!(can_post_to_page(
            &g(&["pages_manage_posts"]),
            Some(&g(&["CREATE_CONTENT", "MESSAGING"]))
        ));
        assert!(!can_post_to_page(&g(&["pages_manage_posts"]), Some(&g(&["MESSAGING"]))));
    }

    #[test]
    fn kiem_luat_dto_trang() {
        let ok = |v: serde_json::Value| UpdatePage::from_json(&v);
        assert_eq!(ok(json!({})).unwrap(), UpdatePage::default());
        assert_eq!(
            ok(json!({ "default_assignee_id": 5, "contact_source_id": 2, "is_active": false })).unwrap(),
            UpdatePage {
                default_assignee_id: Some(5),
                contact_source_id: Some(2),
                is_active: Some(false)
            }
        );
        assert_eq!(
            ok(json!({ "is_active": null })).unwrap().is_active,
            None,
            "null như vắng"
        );
        // Mọi giá trị không phải số nguyên int4 ⇒ câu của class-validator, báo đủ theo thứ tự thuộc tính.
        for bad in [
            json!(null),
            json!("5"),
            json!(1.5),
            json!(2_147_483_648_i64),
            json!(-2_147_483_649_i64),
            json!(true),
            json!([1]),
        ] {
            let e =
                ok(json!({ "default_assignee_id": bad, "contact_source_id": bad, "is_active": "yes" })).unwrap_err();
            let (_, body) = trinity_kernel::error::AppError::from(e).response(true);
            assert_eq!(
                serde_json::to_value(&body.message).unwrap(),
                json!([
                    "default_assignee_id must be an integer number",
                    "contact_source_id must be an integer number",
                    "is_active must be a boolean value"
                ]),
                "{bad}"
            );
        }
        assert!(ok(json!([])).is_err());
    }
}

#[cfg(test)]
mod callback_reason_tests {
    use super::*;

    #[test]
    fn ly_do_loi_dang_nhap() {
        assert_eq!(graph_failure_reason(Some(190)), "token");
        assert_eq!(graph_failure_reason(Some(200)), "permission");
        assert_eq!(graph_failure_reason(Some(10)), "permission");
        assert_eq!(graph_failure_reason(Some(1)), "error");
        assert_eq!(graph_failure_reason(None), "error");
        let mk = |code| {
            graph_to_app(GraphApiError {
                http_status: 400,
                code,
                subcode: None,
                message: "x".to_owned(),
                config_error: false,
            })
        };
        assert_eq!(failure_reason_of(&mk(Some(190))), "token");
        assert_eq!(failure_reason_of(&mk(Some(283))), "permission");
        assert_eq!(failure_reason_of(&mk(None)), "error");
    }
}
