//! Thành viên tổ chức (mô hình Claude Team, PR C; docs/thanh-vien.md): ba vai trò `owner` (đúng một người), `admin`, `member`
//! ở `org_members.role`.
//!
//! - `GET /org/members` (mọi thành viên; API cũ `GET /members` cùng dữ liệu): tên, email, vai trò, trạng thái, ngày tham gia.
//! - `PATCH /org/members/:uid` (Admin): đổi vai trò `admin`/`member` và/hoặc khoá/mở khoá. Không đụng Chủ sở hữu.
//! - `DELETE /org/members/:uid` (Admin): xoá khỏi tổ chức, BẮT BUỘC chọn người nhận dữ liệu (khách, deal, việc kanban...).
//! - `POST /org/members/leave` (mọi thành viên trừ Chủ sở hữu): tự rời tổ chức.
//! - `POST /org/transfer-owner` (Chủ sở hữu): chuyển quyền chủ; chủ cũ thành Admin.

#![allow(clippy::result_large_err)]

use serde_json::{Value, json};
use sqlx::PgConnection;
use trinity_auth::OrgRole;
use trinity_db::types::Timestamp;
use trinity_kernel::error::{AppError, HttpError};

use crate::guards::{Actor, R, assert_can_manage_user, db, lock_admin_mutation, revoke_pending_by};
use crate::service::{Ctx, audit, remove_from_org};

/// Chủ sở hữu hiện tại.
pub async fn owner_of(conn: &mut PgConnection) -> R<Option<i32>> {
    trinity_rbac::membership::owner_id(conn).await.map_err(db)
}

#[derive(sqlx::FromRow)]
struct Row {
    id: i32,
    full_name: String,
    email: String,
    avatar_url: Option<String>,
    status: String,
    role: String,
    joined_at: Timestamp,
    last_used_at: Option<Timestamp>,
    team_id: Option<i32>,
}

/// `GET /org/members` (và `GET /members`): người đang thuộc tổ chức (kể cả bị khoá), Chủ sở hữu trước, rồi Admin, rồi theo tên.
pub async fn list(ctx: &Ctx, actor: &Actor) -> R<Value> {
    let mut conn = ctx.conn(actor.company).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, full_name, email, avatar_url, status, role, joined_at, last_used_at, team_id FROM org_users
          WHERE deleted_at IS NULL
          ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, full_name, id LIMIT 500",
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(db)?;
    let owner = owner_of(&mut conn).await?;
    let plan: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'org_plan'")
        .fetch_optional(&mut *conn)
        .await
        .map_err(db)?;
    let max_users = crate::guards::max_users(plan.as_deref(), actor.company);
    let members: Vec<Value> = rows
        .iter()
        .map(|r| {
            let role = OrgRole::parse(&r.role).unwrap_or(OrgRole::Member);
            json!({
                "id": r.id,
                "user_id": r.id,
                "full_name": r.full_name,
                "email": r.email,
                "avatar_url": r.avatar_url,
                "role": role.as_str(),
                "role_name": role.label(),
                "status": r.status,
                "team_id": r.team_id,
                "joined_at": r.joined_at,
                "last_active_at": r.last_used_at,
            })
        })
        .collect();
    let active = members.iter().filter(|m| m["status"] == "active").count();
    Ok(json!({
        "members": members,
        "me": { "id": actor.user_id, "role": actor.role.as_str() },
        "owner_id": owner,
        "max_users": max_users,
        "active_count": active,
    }))
}

/// `PATCH /org/members/:uid`: `role` (`admin` | `member`) và/hoặc `status` (`active` | `locked`).
pub async fn update(ctx: &Ctx, actor: &Actor, id: i32, role: Option<&str>, status: Option<&str>) -> R<Value> {
    if role.is_none() && status.is_none() {
        return Err(HttpError::validation(vec!["Cần role hoặc status".to_owned()]).into());
    }
    if let Some(r) = role {
        let new = match OrgRole::parse(r) {
            Some(n @ (OrgRole::Admin | OrgRole::Member)) => n,
            _ => {
                return Err(HttpError::validation(vec![
                    "role phải là admin hoặc member (chuyển Chủ sở hữu dùng /org/transfer-owner)".to_owned(),
                ])
                .into());
            }
        };
        set_role(ctx, actor, id, new).await?;
    }
    if let Some(s) = status {
        let dto = crate::service::UpdateUser {
            email: None,
            full_name: None,
            phone: crate::service::Patch::Keep,
            team_id: crate::service::Patch::Keep,
            status: Some(s.to_owned()),
        };
        crate::service::update(ctx, actor, id, &dto).await?;
    }
    let all = list(ctx, actor).await?;
    let me = all["members"]
        .as_array()
        .and_then(|a| a.iter().find(|m| m["id"] == json!(id)).cloned())
        .unwrap_or(Value::Null);
    Ok(me)
}

/// Đổi vai trò giữa Admin và Member. Hạ một Admin thì lời mời còn chờ do họ tạo chết theo (họ không còn mời được).
pub async fn set_role(ctx: &Ctx, actor: &Actor, id: i32, role: OrgRole) -> R<Value> {
    let mut tx = ctx.begin(actor.company).await?;
    let current = assert_can_manage_user(&mut tx, actor, id, "đổi vai trò").await?;
    lock_admin_mutation(&mut tx).await?;
    if current != role {
        sqlx::query(
            "UPDATE org_members SET role = $2 WHERE org_id = trinity_org_id() AND user_id = $1 AND role <> 'owner'",
        )
        .bind(id)
        .bind(role.as_str())
        .execute(&mut *tx)
        .await
        .map_err(db)?;
        if !role.is_admin() {
            revoke_pending_by(&mut tx, actor.company, id).await?;
        }
        audit(
            &mut tx,
            actor.user_id,
            "member.role",
            id,
            json!({ "role": current.as_str() }),
            json!({ "role": role.as_str() }),
        )
        .await?;
    }
    tx.commit().await.map_err(AppError::internal)?;
    Ok(json!({ "user_id": id, "role": role.as_str() }))
}

/// `POST /org/transfer-owner` (và `POST /members/transfer-owner`): Chủ sở hữu chuyển quyền chủ cho một thành viên đang hoạt
/// động; người nhận thành Owner, chủ cũ thành Admin.
pub async fn transfer_owner(ctx: &Ctx, actor: &Actor, to: i32) -> R<Value> {
    if to == actor.user_id {
        return Err(HttpError::bad_request("Bạn đang là Chủ sở hữu").into());
    }
    if !actor.role.is_owner() {
        return Err(HttpError::forbidden("Chỉ Chủ sở hữu mới chuyển được quyền chủ").into());
    }
    // Gói dịch vụ, kiểm bằng kết nối platform XONG và trả lại kết nối TRƯỚC khi mở giao dịch tổ chức (không giữ hai kết nối):
    // (a) người nhận còn chỗ cho thêm một công ty theo gói của họ (403 plan_limit_companies);
    // (b) gói người nhận không thấp hơn gói chủ hiện tại, vì hạn mức khách của công ty theo gói CHỦ SỞ HỮU (409).
    {
        let mut p = ctx.db.platform().acquire().await.map_err(AppError::internal)?;
        if let Some(limit) = trinity_db::plans::org_limit_hit(&mut p, Some(to)).await.map_err(db)? {
            return Err(limit.http().into());
        }
        let from_plan = trinity_db::plans::effective_plan_of_user(&mut p, actor.user_id)
            .await
            .map_err(db)?;
        let to_plan = trinity_db::plans::effective_plan_of_user(&mut p, to)
            .await
            .map_err(db)?;
        if to_plan.rank() < from_plan.rank() {
            let cap = to_plan
                .limits()
                .contacts_per_company
                .map_or_else(|| "không giới hạn".to_owned(), |c| c.to_string());
            return Err(HttpError::conflict(format!(
                "Người nhận đang ở gói {}, công ty sẽ bị giới hạn {cap} khách; hãy nâng gói của người nhận trước khi chuyển quyền chủ",
                to_plan.label()
            ))
            .into());
        }
    }
    let mut tx = ctx.begin(actor.company).await?;
    lock_admin_mutation(&mut tx).await?;
    if owner_of(&mut tx).await? != Some(actor.user_id) {
        return Err(HttpError::forbidden("Chỉ Chủ sở hữu mới chuyển được quyền chủ").into());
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
        return Err(HttpError::bad_request("Người nhận quyền chủ phải là thành viên đang hoạt động").into());
    }
    // Khoá theo người nhận, CÙNG khoá với `create_org`: không tạo thêm công ty của người nhận chen vào lúc đang chuyển.
    sqlx::query("SELECT pg_advisory_xact_lock($1::int, $2::int)")
        .bind(trinity_db::platform::SIGNUP_LOCK)
        .bind(to)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    // Hạ chủ cũ trước (chỉ một owner mỗi tổ chức: chỉ mục duy nhất).
    sqlx::query("UPDATE org_members SET role = 'admin' WHERE org_id = trinity_org_id() AND user_id = $1")
        .bind(actor.user_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    sqlx::query("UPDATE org_members SET role = 'owner' WHERE org_id = trinity_org_id() AND user_id = $1")
        .bind(to)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    audit(
        &mut tx,
        actor.user_id,
        "org.owner",
        to,
        json!({ "ownerId": actor.user_id }),
        json!({ "ownerId": to }),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(json!({ "owner_id": to, "previous_owner_id": actor.user_id }))
}

/// `DELETE /org/members/:uid` (và `DELETE /members/:id`) với `reassign_to` bắt buộc: người nhận dữ liệu của người bị xoá.
pub async fn remove(ctx: &Ctx, actor: &Actor, id: i32, reassign_to: Option<i32>) -> R<Value> {
    let Some(to) = reassign_to else {
        return Err(HttpError::validation(vec![
            "reassign_to: chọn người nhận dữ liệu của thành viên bị xoá".to_owned(),
        ])
        .into());
    };
    remove_from_org(ctx, actor, id, Some(to)).await
}

/// `POST /org/members/leave`: tự rời tổ chức (Chủ sở hữu phải chuyển quyền chủ trước). Dữ liệu đang giao cho mình giữ nguyên
/// (quản trị chuyển sau nếu cần). Phiên ở tổ chức này hết dùng được ngay; web chuyển sang tổ chức khác.
pub async fn leave(ctx: &Ctx, actor: &Actor) -> R<Value> {
    if actor.role.is_owner() {
        return Err(HttpError::forbidden("Chủ sở hữu không rời tổ chức được. Hãy chuyển quyền chủ trước.").into());
    }
    let mut tx = ctx.begin(actor.company).await?;
    lock_admin_mutation(&mut tx).await?;
    revoke_pending_by(&mut tx, actor.company, actor.user_id).await?;
    sqlx::query(
        "UPDATE org_members SET removed_at = now(), team_id = NULL
          WHERE org_id = trinity_org_id() AND user_id = $1 AND role <> 'owner'",
    )
    .bind(actor.user_id)
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    audit(
        &mut tx,
        actor.user_id,
        "member.leave",
        actor.user_id,
        json!({ "role": actor.role.as_str() }),
        Value::Null,
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    ctx.security.blacklist_user(actor.company.id(), actor.user_id).await;
    let orgs = ctx
        .platform
        .memberships(actor.user_id)
        .await
        .map_err(AppError::internal)?;
    let orgs: Vec<Value> = orgs
        .into_iter()
        .map(|m| json!({ "id": m.org.id(), "name": m.org_name, "role": m.role }))
        .collect();
    Ok(json!({ "message": "Đã rời tổ chức", "orgs": orgs }))
}

/// Chuyển mọi thứ gán cho `from` sang `to`: khách, deal, thẻ kanban (+ người tham gia), bản ghi tuỳ biến, người nhận mặc định
/// của fanpage và webhook vào. Chạy trong giao dịch của người gọi.
pub async fn transfer_data(conn: &mut PgConnection, from: i32, to: i32) -> R<()> {
    for sql in [
        "UPDATE contacts SET assigned_to = $2, updated_at = now() WHERE assigned_to = $1",
        "UPDATE deals SET assigned_to = $2, updated_at = now() WHERE assigned_to = $1",
        "UPDATE kanban_cards SET assignee_id = $2 WHERE assignee_id = $1",
        "DELETE FROM kanban_card_assignees WHERE user_id = $1
           AND card_id IN (SELECT card_id FROM kanban_card_assignees WHERE user_id = $2)",
        "UPDATE kanban_card_assignees SET user_id = $2 WHERE user_id = $1",
        "UPDATE custom_records SET owner_id = $2 WHERE owner_id = $1",
        "UPDATE facebook_pages SET default_assignee_id = $2 WHERE default_assignee_id = $1",
        "UPDATE webhook_inbound_sources SET default_assignee_id = $2 WHERE default_assignee_id = $1",
    ] {
        sqlx::query(sql)
            .bind(from)
            .bind(to)
            .execute(&mut *conn)
            .await
            .map_err(db)?;
    }
    Ok(())
}
