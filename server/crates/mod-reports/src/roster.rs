//! `GET /reports/dashboard-filter-roster`: danh sách Nhân viên cho bộ lọc Tổng quan (chuyển từ
//! `dashboard-filter-roster.service.ts`). Không còn cây quản lý: `dept_heads`/`team_leads` luôn rỗng, `sales` là mọi thành viên
//! đang hoạt động của tổ chức (`org_users`); `manager_id` giữ khoá với `null`.

use serde_json::{Value, json};

use crate::{Actor, Ctx, R, db};

pub async fn get(ctx: &Ctx, actor: &Actor) -> R<Value> {
    let mut c = ctx.conn(actor.company).await?;
    let rows: Vec<(i32, String)> = sqlx::query_as(
        "SELECT id, full_name FROM org_users WHERE deleted_at IS NULL AND status = 'active' ORDER BY full_name ASC",
    )
    .fetch_all(&mut *c)
    .await
    .map_err(db)?;
    let sales: Vec<Value> = rows
        .iter()
        .map(|r| json!({ "id": r.0, "full_name": r.1, "manager_id": Value::Null }))
        .collect();
    Ok(json!({ "dept_heads": Vec::<Value>::new(), "team_leads": Vec::<Value>::new(), "sales": sales }))
}
