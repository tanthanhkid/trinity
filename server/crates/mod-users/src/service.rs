//! Người dùng của tổ chức (mô hình Claude Team, PR C): danh sách, xem, xuất, thêm trực tiếp (có mật khẩu), sửa, khoá trong tổ
//! chức, xoá khỏi tổ chức kèm chuyển dữ liệu, đặt lại mật khẩu, nhóm. Trạng thái khoá/xoá và nhóm là của tư cách thành viên
//! (`org_members`), không phải của tài khoản: người dùng có thể thuộc nhiều tổ chức. Việc đụng tới TÀI KHOẢN (email, mật khẩu)
//! chỉ làm được khi người đó chỉ thuộc tổ chức này ([`crate::guards::assert_account_only_here`]).
//!
//! Mọi thành viên thấy mọi người của tổ chức (kể cả email, SĐT); thao tác ghi do router chặn ở mức Admin.

#![allow(clippy::result_large_err)]

use std::sync::Arc;

use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgConnection, Postgres, QueryBuilder};
use trinity_auth::{OrgRole, Security, password};
use trinity_db::platform::{Platform, PlatformError, conflict_from_trigger};
use trinity_db::types::Timestamp;
use trinity_db::{CompanyRef, Db, TenantTx};
use trinity_kernel::error::{AppError, HttpError};

use crate::guards::{
    Actor, R, assert_account_only_here, assert_can_manage_user, assert_user_slot_available, db, lock_admin_mutation,
    revoke_pending_by, revoke_pending_for_email,
};

/// Phụ thuộc của module: dựng một lần ở `serve` rồi chia sẻ.
pub struct Ctx {
    pub db: Db,
    pub platform: Platform,
    pub security: Arc<Security>,
}

impl Ctx {
    pub async fn conn(&self, company: CompanyRef) -> R<trinity_db::TenantConn> {
        let t = self.db.tenant(company).await.map_err(AppError::internal)?;
        t.acquire().await.map_err(AppError::internal)
    }

    pub async fn begin(&self, company: CompanyRef) -> R<TenantTx> {
        let t = self.db.tenant(company).await.map_err(AppError::internal)?;
        t.begin().await.map_err(AppError::internal)
    }
}

/// Lỗi ghi `users`: lỗi trigger email/route giữa các tổ chức thành 409 đúng câu.
fn wr(e: sqlx::Error) -> AppError {
    match conflict_from_trigger(&e) {
        Some(m) => HttpError::conflict(m).into(),
        None => db(e),
    }
}

pub(crate) fn mask_email(email: &str) -> String {
    match email.split_once('@') {
        None => "***".to_owned(),
        Some((local, domain)) => match local.chars().next() {
            Some(c) if local.chars().count() > 1 => format!("{c}***@{domain}"),
            _ => format!("*@{domain}"),
        },
    }
}

/// Trường PATCH: không gửi (giữ), gửi `null` (xoá), gửi giá trị (đặt).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Patch<T> {
    Keep,
    Clear,
    Set(T),
}

fn patch_of<T>(v: &Value, key: &str, get: impl Fn(&Value) -> Option<T>) -> Patch<T> {
    match v.get(key) {
        None => Patch::Keep,
        Some(Value::Null) => Patch::Clear,
        Some(x) => get(x).map_or(Patch::Keep, Patch::Set),
    }
}

/// Số nguyên như `@IsInt` của class-validator: `3` và `3.0` đều nhận (JS không phân biệt), `3.5` thì không.
pub fn int4(v: &Value) -> Option<i32> {
    let n = v.as_i64().or_else(|| {
        v.as_f64()
            .filter(|f| f.is_finite() && f.fract() == 0.0 && f.abs() < 9.0e15)
            .map(|f| f as i64)
    })?;
    i32::try_from(n).ok()
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

// ---------------------------------------------------------------- danh sách

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortBy {
    Email,
    FullName,
    Status,
    CreatedAt,
}

impl SortBy {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "email" => Self::Email,
            "full_name" => Self::FullName,
            "status" => Self::Status,
            "created_at" => Self::CreatedAt,
            _ => return None,
        })
    }

    fn column(self) -> &'static str {
        match self {
            Self::Email => "u.email",
            Self::FullName => "u.full_name",
            Self::Status => "u.status",
            Self::CreatedAt => "u.joined_at",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ListParams {
    pub page: i64,
    pub limit: i64,
    pub team_id: Option<i32>,
    /// Lọc theo vai trò tổ chức (`owner`/`admin`/`member`, hoặc nhãn tiếng Việt).
    pub roles: Vec<String>,
    pub search: Option<String>,
    pub status: Option<String>,
    pub sort_by: Option<SortBy>,
    pub desc: Option<bool>,
}

impl Default for ListParams {
    fn default() -> Self {
        Self {
            page: 1,
            limit: 20,
            team_id: None,
            roles: Vec::new(),
            search: None,
            status: None,
            sort_by: None,
            desc: None,
        }
    }
}

#[derive(FromRow)]
struct ListRow {
    id: i32,
    email: String,
    full_name: String,
    phone: Option<String>,
    avatar_url: Option<String>,
    team_id: Option<i32>,
    status: String,
    role: String,
    created_at: Timestamp,
    joined_at: Timestamp,
    team_name: Option<String>,
}

fn role_of(s: &str) -> OrgRole {
    OrgRole::parse(s).unwrap_or(OrgRole::Member)
}

/// Mã vai trò từ bộ lọc (`admin`, `Quản trị`…).
fn role_key(s: &str) -> Option<&'static str> {
    [OrgRole::Owner, OrgRole::Admin, OrgRole::Member]
        .into_iter()
        .find(|r| s.eq_ignore_ascii_case(r.as_str()) || s == r.label())
        .map(OrgRole::as_str)
}

fn push_filters(qb: &mut QueryBuilder<Postgres>, p: &ListParams) {
    if let Some(t) = p.team_id {
        qb.push(" AND u.team_id = ").push_bind(t);
    }
    if let Some(s) = p.status.as_deref().filter(|s| !s.is_empty()) {
        qb.push(" AND u.status = ").push_bind(s.to_owned());
    }
    if let Some(s) = p.search.as_deref().filter(|s| !s.is_empty()) {
        let pat = format!("%{s}%");
        qb.push(" AND (u.full_name ILIKE ")
            .push_bind(pat.clone())
            .push(" OR u.email ILIKE ")
            .push_bind(pat)
            .push(")");
    }
    let keys: Vec<String> = p.roles.iter().filter_map(|r| role_key(r)).map(str::to_owned).collect();
    if !p.roles.is_empty() {
        qb.push(" AND u.role = ANY(").push_bind(keys).push(")");
    }
}

fn user_json(u: ListRow) -> Value {
    let role = role_of(&u.role);
    json!({
        "id": u.id, "email": u.email, "full_name": u.full_name, "phone": u.phone, "avatar_url": u.avatar_url,
        "team_id": u.team_id, "manager_id": Value::Null, "status": u.status, "created_at": u.created_at,
        "joined_at": u.joined_at, "role": role.as_str(), "role_name": role.label(),
        "team": u.team_name.map(|n| json!({ "name": n })),
        "manager": Value::Null,
        "roles": [role.label()],
    })
}

const LIST_SELECT: &str = "SELECT u.id, u.email, u.full_name, u.phone, u.avatar_url, u.team_id, u.status, u.role, \
     u.created_at, u.joined_at, t.name AS team_name FROM org_users u LEFT JOIN teams t ON t.id = u.team_id WHERE true";

/// `GET /users`: người của tổ chức (chưa bị xoá khỏi tổ chức).
pub async fn list(ctx: &Ctx, actor: &Actor, p: &ListParams) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    let mut qb = QueryBuilder::<Postgres>::new(LIST_SELECT);
    push_filters(&mut qb, p);
    qb.push(" AND u.deleted_at IS NULL ORDER BY ");
    match p.sort_by {
        Some(s) => {
            qb.push(s.column())
                .push(if p.desc == Some(true) { " DESC" } else { " ASC" })
                .push(", u.id ASC");
        }
        None => {
            qb.push("u.id ASC");
        }
    }
    let page = p.page.max(1);
    let limit = p.limit.clamp(0, 1000);
    qb.push(" LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind((page - 1).checked_mul(limit).unwrap_or(i64::MAX));
    let rows: Vec<ListRow> = qb.build_query_as().fetch_all(&mut *conn).await.map_err(db)?;
    let mut cq = QueryBuilder::<Postgres>::new("SELECT count(*) FROM org_users u WHERE true");
    push_filters(&mut cq, p);
    cq.push(" AND u.deleted_at IS NULL");
    let total: i64 = cq.build_query_scalar().fetch_one(&mut *conn).await.map_err(db)?;
    let data: Vec<Value> = rows.into_iter().map(user_json).collect();
    Ok(json!({ "data": data, "total": total, "page": p.page, "limit": p.limit }))
}

/// `GET /users/:id`: người của tổ chức (kể cả đã khoá); đã bị xoá khỏi tổ chức ⇒ 404.
pub async fn find_by_id(ctx: &Ctx, actor: &Actor, id: i32) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    let u: Option<ListRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{LIST_SELECT} AND u.id = $1 AND u.deleted_at IS NULL"
    )))
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(db)?;
    let u = u.ok_or_else(|| HttpError::not_found("Không tìm thấy người dùng"))?;
    Ok(user_json(u))
}

/// Dòng cho xuất Excel: (tên, vai trò, trạng thái), cùng bộ lọc với danh sách, sắp theo tên nếu không chọn khác.
pub async fn export_rows(ctx: &Ctx, actor: &Actor, p: &ListParams) -> R<Vec<(String, Vec<String>, String)>> {
    let mut out = Vec::new();
    let mut page = 1;
    loop {
        let r = list(
            ctx,
            actor,
            &ListParams {
                page,
                limit: 1000,
                sort_by: p.sort_by.or(Some(SortBy::FullName)),
                desc: p.desc.or(Some(false)),
                ..p.clone()
            },
        )
        .await?;
        let rows = r["data"].as_array().cloned().unwrap_or_default();
        let n = rows.len();
        for u in rows {
            out.push((
                u["full_name"].as_str().unwrap_or_default().to_owned(),
                vec![u["role_name"].as_str().unwrap_or_default().to_owned()],
                u["status"].as_str().unwrap_or_default().to_owned(),
            ));
        }
        if n < 1000 {
            break;
        }
        page += 1;
    }
    Ok(out)
}

// ---------------------------------------------------------------- nhật ký

async fn log_password_change(ctx: &Ctx, company: CompanyRef, actor: Option<i32>, target: i32, method: &str) {
    let res = async {
        let mut c = ctx.conn(company).await?;
        sqlx::query(
            "INSERT INTO audit_logs (user_id, action, resource, resource_id, ip_address, metadata) \
             VALUES ($1, 'password_change', 'users', $2, NULL, $3)",
        )
        .bind(actor)
        .bind(target)
        .bind(json!({ "method": method, "actor_role": null, "target_user_id": target }))
        .execute(&mut *c)
        .await
        .map_err(db)?;
        Ok::<(), AppError>(())
    }
    .await;
    if res.is_err() {
        tracing::error!("không ghi được nhật ký đổi mật khẩu [method={method} target={target}]");
    }
}

/// Ghi `rbac_audit_log` (nhật ký thay đổi thành viên) trên kết nối của giao dịch.
pub(crate) async fn audit(
    conn: &mut PgConnection,
    actor: i32,
    action: &str,
    target: i32,
    before: Value,
    after: Value,
) -> R<()> {
    sqlx::query(
        "INSERT INTO rbac_audit_log (actor_id, action, target_type, target_id, before, after) VALUES ($1, $2, 'user', $3, $4, $5)",
    )
    .bind(actor)
    .bind(action)
    .bind(target)
    .bind(before)
    .bind(after)
    .execute(&mut *conn)
    .await
    .map_err(db)?;
    Ok(())
}

// ---------------------------------------------------------------- tạo, sửa

#[derive(Debug, Clone)]
pub struct CreateUser {
    pub email: String,
    pub full_name: String,
    pub password: String,
    pub team_id: Option<i32>,
    pub role: OrgRole,
}

impl CreateUser {
    /// Kiểm body như `CreateUserDto` (câu lỗi của class-validator, theo thứ tự trường). `role` = `admin` | `member`
    /// (mặc định `member`).
    pub fn parse(body: &Value) -> Result<Self, HttpError> {
        let mut errors = Vec::new();
        let s = |k: &str| body.get(k).and_then(Value::as_str);
        let email = s("email");
        if email.is_none_or(|e| !valid_email(e)) {
            errors.push("Email không hợp lệ".to_owned());
        }
        if s("full_name").is_none() {
            errors.push("full_name must be a string".to_owned());
        }
        match s("password") {
            None => {
                errors.push("password must be a string".to_owned());
                errors.push("Mật khẩu tối thiểu 8 ký tự".to_owned());
            }
            Some(p) if p.chars().count() < 8 => errors.push("Mật khẩu tối thiểu 8 ký tự".to_owned()),
            Some(_) => {}
        }
        let team_id = match body.get("team_id") {
            None | Some(Value::Null) => None,
            Some(v) => {
                let n = int4(v);
                if n.is_none() {
                    errors.push("team_id must be an integer number".to_owned());
                }
                n
            }
        };
        let role = match s("role") {
            None => OrgRole::Member,
            Some(r) => match OrgRole::parse(r) {
                Some(r @ (OrgRole::Admin | OrgRole::Member)) => r,
                _ => {
                    errors.push("role phải là admin hoặc member".to_owned());
                    OrgRole::Member
                }
            },
        };
        if !errors.is_empty() {
            return Err(HttpError::validation(errors));
        }
        Ok(Self {
            email: email.unwrap_or_default().to_owned(),
            full_name: s("full_name").unwrap_or_default().to_owned(),
            password: s("password").unwrap_or_default().to_owned(),
            team_id,
            role,
        })
    }
}

/// `isEmail` của class-validator, rút gọn: một `@`, phần trước và domain không rỗng, domain có dấu chấm, không khoảng trắng.
pub fn valid_email(e: &str) -> bool {
    let Some((local, domain)) = e.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !e.contains(char::is_whitespace)
        && domain.contains('.')
        && !domain.starts_with(['.', '-'])
        && !domain.ends_with(['.', '-'])
        && !domain.contains("..")
        && !domain.contains('@')
        && local.len() <= 64
        && e.len() <= 254
}

fn taken(e: PlatformError) -> AppError {
    match e {
        PlatformError::Conflict(m) => HttpError::conflict(m).into(),
        other => AppError::internal(other),
    }
}

async fn assert_team(conn: &mut PgConnection, team_id: i32) -> R<()> {
    let team: Option<i32> = sqlx::query_scalar("SELECT id FROM teams WHERE id = $1")
        .bind(team_id)
        .fetch_optional(&mut *conn)
        .await
        .map_err(db)?;
    if team.is_none() {
        return Err(HttpError::not_found("Không tìm thấy team").into());
    }
    Ok(())
}

/// `POST /users`: quản trị thêm thẳng một tài khoản MỚI (có mật khẩu) vào tổ chức. Email đã là tài khoản ở tổ chức khác ⇒ 409
/// (người đã có tài khoản vào tổ chức bằng lời mời).
pub async fn create(ctx: &Ctx, actor: &Actor, input: &CreateUser) -> R<Value> {
    let email = input.email.trim().to_lowercase();
    ctx.platform
        .assert_email_available(&email, actor.company)
        .await
        .map_err(taken)?;
    {
        let mut conn = ctx.conn(actor.company).await?;
        let existing: Option<(i32, Option<Timestamp>)> =
            sqlx::query_as("SELECT id, deleted_at FROM org_users WHERE lower(email) = lower($1) ORDER BY id LIMIT 1")
                .bind(&email)
                .fetch_optional(&mut *conn)
                .await
                .map_err(db)?;
        if existing.is_some() {
            return Err(HttpError::conflict("Email đã tồn tại").into());
        }
        if let Some(t) = input.team_id {
            assert_team(&mut conn, t).await?;
        }
    }
    let hash = password::hash(input.password.clone())
        .await
        .map_err(AppError::internal)?;
    let mut tx = ctx.begin(actor.company).await?;
    revoke_pending_for_email(&mut tx, actor.company, &email).await?;
    assert_user_slot_available(&mut tx, actor.company).await?;
    let row: (i32, String, String, String) = sqlx::query_as(
        "INSERT INTO users (email, full_name, password_hash, password_updated_at, updated_at) \
         VALUES ($1, $2, $3, now(), now()) RETURNING id, email, full_name, status",
    )
    .bind(&email)
    .bind(&input.full_name)
    .bind(hash)
    .fetch_one(&mut *tx)
    .await
    .map_err(wr)?;
    // Trigger đã thêm tư cách thành viên `member`; đặt vai trò và nhóm.
    sqlx::query("UPDATE org_members SET role = $2, team_id = $3 WHERE org_id = trinity_org_id() AND user_id = $1")
        .bind(row.0)
        .bind(input.role.as_str())
        .bind(input.team_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    audit(
        &mut tx,
        actor.user_id,
        "member.create",
        row.0,
        Value::Null,
        json!({ "role": input.role.as_str() }),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    ensure_free_plan(ctx, &email).await;
    log_password_change(ctx, actor.company, Some(actor.user_id), row.0, "user_create").await;
    Ok(json!({
        "id": row.0, "email": row.1, "full_name": row.2, "team_id": input.team_id, "manager_id": Value::Null,
        "status": row.3, "role": input.role.as_str(),
    }))
}

#[derive(Debug, Clone)]
pub struct UpdateUser {
    pub email: Option<String>,
    pub full_name: Option<String>,
    pub phone: Patch<String>,
    pub team_id: Patch<i32>,
    pub status: Option<String>,
}

impl UpdateUser {
    /// Từ body đã qua K15 (`UpdateUserDto`, lenient): trường không gửi giữ nguyên, `null` ở cột nullable là xoá. `manager_id`
    /// (cây quản lý đã bỏ) và `reassign_to` được nhận rồi bỏ qua.
    pub fn from_validated(v: &Value) -> Self {
        Self {
            email: v.get("email").and_then(Value::as_str).map(|e| e.trim().to_owned()),
            full_name: v.get("full_name").and_then(Value::as_str).map(str::to_owned),
            phone: patch_of(v, "phone", text),
            team_id: patch_of(v, "team_id", int4),
            status: v.get("status").and_then(Value::as_str).map(str::to_owned),
        }
    }
}

/// Khoá (`locked`) hoặc mở khoá (`active`) tư cách thành viên trong giao dịch. Khoá: lời mời còn chờ do người đó tạo chết, phiên
/// của người đó trong tổ chức bị đá ra (guard đọc tư cách thành viên mỗi request).
async fn set_member_status(tx: &mut TenantTx, actor: &Actor, id: i32, status: &str) -> R<()> {
    if status != "active" && status != "locked" {
        return Err(HttpError::validation(vec!["status phải là active hoặc locked".to_owned()]).into());
    }
    let (_, current, _) = crate::guards::membership(tx, id).await?;
    if current == status {
        return Ok(());
    }
    if status == "active" {
        assert_user_slot_available(tx, actor.company).await?;
    } else {
        lock_admin_mutation(tx).await?;
        revoke_pending_by(tx, actor.company, id).await?;
    }
    sqlx::query("UPDATE org_members SET status = $2 WHERE org_id = trinity_org_id() AND user_id = $1")
        .bind(id)
        .bind(status)
        .execute(&mut **tx)
        .await
        .map_err(db)?;
    audit(
        tx,
        actor.user_id,
        "member.lock",
        id,
        json!({ "status": current }),
        json!({ "status": status }),
    )
    .await
}

/// Người dùng mới tạo: ghi dòng gói Free (không đè dòng có sẵn). Chạy SAU commit trên kết nối platform; lỗi chỉ ghi log vì người
/// không có dòng sau mốc `plan_rollout` vẫn được tính Free.
async fn ensure_free_plan(ctx: &Ctx, email: &str) {
    let r = async {
        let mut p = ctx.db.platform().acquire().await.map_err(|e| e.to_string())?;
        trinity_db::plans::ensure_free(&mut p, email)
            .await
            .map_err(|e| e.to_string())
    }
    .await;
    if let Err(e) = r {
        tracing::warn!("[user-create] ghi gói Free lỗi: {e}");
    }
}

/// Giao dịch platform của đổi email: đổi `users.email` + dời gói + nhật ký (cũng dùng để hoàn lại: `from` ↔ `to`).
async fn change_email_platform(ctx: &Ctx, from: &str, to: &str, id: i32, by: &str) -> R<()> {
    let mut ptx = ctx.db.platform().begin().await.map_err(AppError::internal)?;
    sqlx::query("UPDATE users SET updated_at = now(), email = $2 WHERE id = $1")
        .bind(id)
        .bind(to)
        .execute(&mut *ptx)
        .await
        .map_err(wr)?;
    trinity_db::plans::move_plan_on_email_change(&mut ptx, from, to, by)
        .await
        .map_err(db)?;
    ptx.commit().await.map_err(AppError::internal)?;
    Ok(())
}

/// Phần của tổ chức trong `PATCH /users/:id`: trạng thái, nhóm, hồ sơ (không gồm email), một giao dịch.
async fn apply_tenant_update(ctx: &Ctx, actor: &Actor, id: i32, dto: &UpdateUser) -> R<()> {
    let mut tx = ctx.begin(actor.company).await?;
    if let Some(s) = &dto.status {
        set_member_status(&mut tx, actor, id, s).await?;
    }
    match dto.team_id {
        Patch::Keep => {}
        Patch::Clear => {
            sqlx::query("UPDATE org_members SET team_id = NULL WHERE org_id = trinity_org_id() AND user_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
        Patch::Set(t) => {
            sqlx::query("UPDATE org_members SET team_id = $2 WHERE org_id = trinity_org_id() AND user_id = $1")
                .bind(id)
                .bind(t)
                .execute(&mut *tx)
                .await
                .map_err(db)?;
        }
    }
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE users SET updated_at = now()");
    if let Some(n) = &dto.full_name {
        qb.push(", full_name = ").push_bind(n.clone());
    }
    match &dto.phone {
        Patch::Keep => {}
        Patch::Clear => {
            qb.push(", phone = NULL");
        }
        Patch::Set(p) => {
            qb.push(", phone = ").push_bind(p.clone());
        }
    }
    qb.push(" WHERE id = ").push_bind(id);
    qb.build().execute(&mut *tx).await.map_err(wr)?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(())
}

/// `PATCH /users/:id`: tên, SĐT, nhóm, trạng thái (khoá trong tổ chức). Đổi email/tên/SĐT (hồ sơ của tài khoản) chỉ khi tài
/// khoản chỉ thuộc tổ chức này; nhóm và trạng thái là của tư cách thành viên nên luôn sửa được.
pub async fn update(ctx: &Ctx, actor: &Actor, id: i32, dto: &UpdateUser) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    assert_can_manage_user(&mut conn, actor, id, "sửa").await?;
    let current: (String,) = sqlx::query_as("SELECT email FROM users WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await
        .map_err(db)?;
    let new_email = dto
        .email
        .clone()
        .filter(|e| !e.is_empty() && e.to_lowercase() != current.0.to_lowercase());
    if let Some(e) = &new_email {
        if !valid_email(e) {
            return Err(HttpError::validation(vec!["Email không hợp lệ".to_owned()]).into());
        }
        assert_account_only_here(&ctx.db, actor.company, id).await?;
        if ctx
            .platform
            .user_id_by_email(e)
            .await
            .map_err(AppError::internal)?
            .is_some_and(|other| other != id)
        {
            return Err(HttpError::conflict("Email đã tồn tại").into());
        }
    }
    // Tên, SĐT là hồ sơ của TÀI KHOẢN (dùng chung mọi tổ chức của người đó): chỉ sửa khi tài khoản chỉ thuộc tổ chức này.
    if new_email.is_none() && (dto.full_name.is_some() || dto.phone != Patch::Keep) {
        assert_account_only_here(&ctx.db, actor.company, id).await?;
    }
    if let Patch::Set(t) = dto.team_id {
        assert_team(&mut conn, t).await?;
    }
    // Kiểm TRƯỚC mọi điều kiện của phần tổ chức (giá trị trạng thái, còn chỗ người dùng khi mở khoá) để đổi email không bị commit
    // rồi mới phát hiện phần tổ chức không thể xong.
    if let Some(s) = &dto.status {
        if s != "active" && s != "locked" {
            return Err(HttpError::validation(vec!["status phải là active hoặc locked".to_owned()]).into());
        }
        let (_, cur, _) = crate::guards::membership(&mut conn, id).await?;
        if s == "active" && cur != "active" {
            assert_user_slot_available(&mut conn, actor.company).await?;
        }
    }
    drop(conn);
    // Đổi email: câu UPDATE `users` + dời gói dịch vụ (khoá `user_plans` là email) + nhật ký chạy trong MỘT giao dịch platform và
    // commit TRƯỚC phần của tổ chức (hai giao dịch không được cùng giữ dòng `users` này). Mọi điều kiện của phần tổ chức đã kiểm ở
    // trên; nếu vẫn lỗi (đua), phần platform được hoàn lại bằng giao dịch bù để không để email đổi mà các sửa khác không áp.
    if let Some(e) = &new_email {
        change_email_platform(ctx, &current.0, e, id, &format!("email-change:user#{}", actor.user_id)).await?;
    }
    let tenant_part = apply_tenant_update(ctx, actor, id, dto).await;
    if let Err(err) = tenant_part {
        if let Some(e) = &new_email
            && let Err(re) = change_email_platform(
                ctx,
                e,
                &current.0,
                id,
                &format!("email-change-rollback:user#{}", actor.user_id),
            )
            .await
        {
            tracing::error!("[user-update] hoàn lại email user#{id} lỗi: {re:?}");
        }
        return Err(err);
    }
    if dto.status.as_deref() == Some("locked") {
        ctx.security.blacklist_user(actor.company.id(), id).await;
    }
    let mut out = match find_by_id(ctx, actor, id).await? {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    out.remove("roles");
    Ok(Value::Object(out))
}

/// `PATCH /users/:id/reset-password`: quản trị đặt mật khẩu mới cho tài khoản chỉ thuộc tổ chức này, thu hồi mọi phiên.
pub async fn reset_password(ctx: &Ctx, actor: &Actor, id: i32, new_password: Option<&str>) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    assert_can_manage_user(&mut conn, actor, id, "đặt lại mật khẩu cho").await?;
    assert_account_only_here(&ctx.db, actor.company, id).await?;
    let pw = new_password.filter(|p| !p.trim().is_empty());
    let Some(pw) = pw else {
        return Err(HttpError::bad_request("Vui lòng nhập mật khẩu mới").into());
    };
    let email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await
        .map_err(db)?;
    let hash = password::hash(pw.to_owned()).await.map_err(AppError::internal)?;
    sqlx::query("UPDATE users SET password_hash = $1, password_updated_at = now(), tokens_valid_after = now(), updated_at = now() WHERE id = $2")
        .bind(hash)
        .bind(id)
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    drop(conn);
    ctx.security.blacklist_user(actor.company.id(), id).await;
    tracing::warn!(
        "[user-reset-password] actor={} target={id} email={}",
        actor.user_id,
        mask_email(&email)
    );
    log_password_change(ctx, actor.company, Some(actor.user_id), id, "admin_reset").await;
    Ok(json!({ "message": "Đã reset mật khẩu thành công" }))
}

/// `GET /users/:id/password-history`: ai/khi nào/qua đường nào (không bao giờ trả mật khẩu hay hash), 50 dòng mới nhất.
pub async fn password_history(ctx: &Ctx, actor: &Actor, id: i32) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    crate::guards::membership(&mut conn, id).await?;
    #[derive(FromRow)]
    struct Log {
        id: i32,
        user_id: Option<i32>,
        metadata: Option<sqlx::types::Json<Value>>,
        ip_address: Option<String>,
        created_at: Timestamp,
    }
    let logs: Vec<Log> = sqlx::query_as(
        "SELECT id, user_id, metadata, ip_address, created_at FROM audit_logs \
         WHERE action = 'password_change' AND resource = 'users' AND resource_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await
    .map_err(db)?;
    let actor_ids: Vec<i32> = logs.iter().filter_map(|l| l.user_id).collect();
    let actors: Vec<(i32, String, String)> =
        sqlx::query_as("SELECT id, email, full_name FROM users WHERE id = ANY($1)")
            .bind(actor_ids)
            .fetch_all(&mut *conn)
            .await
            .map_err(db)?;
    Ok(Value::Array(
        logs.into_iter()
            .map(|l| {
                let a = l.user_id.and_then(|u| actors.iter().find(|x| x.0 == u));
                json!({
                    "id": l.id, "created_at": l.created_at,
                    "method": l.metadata.as_ref().and_then(|m| m.0.get("method")).cloned().unwrap_or(Value::Null),
                    "actor_id": l.user_id, "actor_email": a.map(|x| x.1.clone()), "actor_full_name": a.map(|x| x.2.clone()),
                    "ip_address": l.ip_address,
                })
            })
            .collect(),
    ))
}

/// `DELETE /users/:id`: khoá trong tổ chức (giữ tư cách thành viên, mở khoá lại được bằng `PATCH status=active`).
pub async fn lock(ctx: &Ctx, actor: &Actor, id: i32) -> R<Value> {
    let mut tx = ctx.begin(actor.company).await?;
    assert_can_manage_user(&mut tx, actor, id, "khoá").await?;
    set_member_status(&mut tx, actor, id, "locked").await?;
    tx.commit().await.map_err(AppError::internal)?;
    ctx.security.blacklist_user(actor.company.id(), id).await;
    Ok(json!({ "message": "Đã khoá tài khoản trong tổ chức" }))
}

/// Xoá `id` khỏi tổ chức: chuyển dữ liệu đang giao cho người đó sang `data_to` (nếu có) TRONG cùng giao dịch, huỷ lời mời họ
/// tạo, đánh dấu `removed_at` (dòng giữ lại để tên còn hiện trên bản ghi cũ). Tài khoản không bị xoá (có thể ở tổ chức khác);
/// mọi phiên của họ ở tổ chức này hết dùng được ngay (guard đọc tư cách thành viên mỗi request).
pub async fn remove_from_org(ctx: &Ctx, actor: &Actor, id: i32, data_to: Option<i32>) -> R<Value> {
    let mut tx = ctx.begin(actor.company).await?;
    let role = assert_can_manage_user(&mut tx, actor, id, "xoá").await?;
    lock_admin_mutation(&mut tx).await?;
    if let Some(to) = data_to {
        if to == id {
            return Err(HttpError::bad_request("Người nhận dữ liệu phải khác người bị xoá").into());
        }
        let ok: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT {}",
            trinity_rbac::membership::active_member_sql("$1")
        )))
        .bind(to)
        .fetch_one(&mut *tx)
        .await
        .map_err(db)?;
        if !ok {
            return Err(HttpError::bad_request("Người nhận dữ liệu phải là thành viên đang hoạt động").into());
        }
        crate::members::transfer_data(&mut tx, id, to).await?;
    }
    revoke_pending_by(&mut tx, actor.company, id).await?;
    sqlx::query(
        "UPDATE org_members SET removed_at = now(), team_id = NULL WHERE org_id = trinity_org_id() AND user_id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    audit(
        &mut tx,
        actor.user_id,
        "member.remove",
        id,
        json!({ "role": role.as_str() }),
        json!({ "data_to": data_to }),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    ctx.security.blacklist_user(actor.company.id(), id).await;
    Ok(json!({ "message": "Đã xoá khỏi tổ chức", "user_id": id, "data_to": data_to }))
}

/// `DELETE /users/:id/permanent` (API cũ, chỉ Chủ sở hữu): xoá khỏi tổ chức, chuyển dữ liệu nếu có `reassign_to`.
pub async fn permanent_delete(ctx: &Ctx, actor: &Actor, id: i32, reassign_to: Option<i32>) -> R<Value> {
    remove_from_org(ctx, actor, id, reassign_to).await
}

/// `PATCH /users/:id/team`.
pub async fn assign_team(ctx: &Ctx, actor: &Actor, id: i32, team_id: i32) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    crate::guards::membership(&mut conn, id).await?;
    assert_team(&mut conn, team_id).await?;
    sqlx::query("UPDATE org_members SET team_id = $2 WHERE org_id = trinity_org_id() AND user_id = $1")
        .bind(id)
        .bind(team_id)
        .execute(&mut *conn)
        .await
        .map_err(db)?;
    let (email, full_name): (String, String) = sqlx::query_as("SELECT email, full_name FROM users WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await
        .map_err(db)?;
    Ok(json!({ "id": id, "email": email, "full_name": full_name, "team_id": team_id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_va_che_email() {
        for ok in ["a@b.co", "nguyen.van+x@mail.example.com"] {
            assert!(valid_email(ok), "{ok}");
        }
        for bad in ["", "a", "a@", "@b.co", "a@b", "a b@c.co", "a@b..co", "a@@b.co"] {
            assert!(!valid_email(bad), "{bad}");
        }
        assert_eq!(mask_email("abc@d.com"), "a***@d.com");
        assert_eq!(mask_email("a@d.com"), "*@d.com");
        assert_eq!(mask_email("khong"), "***");
    }

    #[test]
    fn kiem_body_tao() {
        let ok = CreateUser::parse(&json!({ "email": "a@b.co", "full_name": "A", "password": "12345678" })).unwrap();
        assert_eq!((ok.team_id, ok.role), (None, OrgRole::Member));
        let msgs = |v: Value| match CreateUser::parse(&v) {
            Err(e) => serde_json::from_str::<Value>(&serde_json::to_string(&e.body().message).unwrap()).unwrap(),
            Ok(_) => Value::Null,
        };
        assert_eq!(
            msgs(json!({ "email": "x", "full_name": 1, "password": "123", "team_id": "a", "role": "owner" })),
            json!([
                "Email không hợp lệ",
                "full_name must be a string",
                "Mật khẩu tối thiểu 8 ký tự",
                "team_id must be an integer number",
                "role phải là admin hoặc member"
            ])
        );
    }

    #[test]
    fn patch_ba_trang_thai() {
        let v = json!({ "phone": null, "team_id": 3, "x": "y" });
        assert_eq!(patch_of(&v, "phone", text), Patch::Clear);
        assert_eq!(patch_of(&v, "team_id", int4), Patch::Set(3));
        assert_eq!(patch_of(&v, "x", int4), Patch::Keep);
        assert_eq!(patch_of(&v, "khong_co", int4), Patch::Keep);
    }

    #[test]
    fn so_nguyen_nhan_ca_dang_thuc_nguyen() {
        assert_eq!(int4(&json!(3)), Some(3));
        assert_eq!(int4(&json!(3.0)), Some(3), "JS không phân biệt 3 và 3.0");
        assert_eq!(int4(&json!(3.5)), None);
        assert_eq!(int4(&json!("3")), None);
        assert_eq!(int4(&json!(2_147_483_648i64)), None);
    }

    #[test]
    fn loc_vai_tro() {
        assert_eq!(role_key("admin"), Some("admin"));
        assert_eq!(role_key("Quản trị"), Some("admin"));
        assert_eq!(role_key("xyz"), None);
    }
}
