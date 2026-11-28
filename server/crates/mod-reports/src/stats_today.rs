//! `GET /reports/dashboard-stats-today`: thẻ "quan tâm" hôm nay so với hôm qua (chuyển từ
//! `dashboard-stats-today.service.ts`). Khối thiếu quyền nguồn (`contacts.view`) trả `null`, không phải 0. Cache 15 giây.

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sqlx::PgConnection;

use crate::Who;
use crate::cache::ReadCache;
use crate::overview::scope_label;
use crate::period::{VnRange, day_range};
use crate::{Actor, Ctx, R, db, now, owner_part};

pub const TTL: Duration = Duration::from_secs(15);
const CACHE_VERSION: &str = "v22";

pub(crate) async fn count_contacts(conn: &mut PgConnection, owner: &Who, r: VnRange) -> R<i64> {
    let (all, ids) = owner.split();
    sqlx::query_scalar(
        "SELECT count(*) FROM contacts WHERE deleted_at IS NULL AND created_at >= $1 AND created_at < $2 AND ($3 OR assigned_to = ANY($4) OR created_by_id = ANY($4))",
    )
    .bind(r.start)
    .bind(r.end)
    .bind(all)
    .bind(&ids)
    .fetch_one(&mut *conn)
    .await
    .map_err(db)
}

pub async fn get(ctx: &Ctx, actor: &Actor) -> R<Value> {
    get_at(ctx, actor, now()).await
}

pub async fn get_at(ctx: &Ctx, actor: &Actor, at: DateTime<Utc>) -> R<Value> {
    let contacts = Who::All;
    let key = ReadCache::tenant_key(
        actor.company,
        &format!(
            "dashboard:{CACHE_VERSION}:today:{}:k{}",
            actor.user_id,
            owner_part(Some(&contacts))
        ),
    );
    if let Some(hit) = ctx.cache.get(&key) {
        return Ok(hit);
    }
    let mut c = ctx.conn(actor.company).await?;
    let today = count_contacts(&mut c, &contacts, day_range(0, at)).await?;
    let yesterday = count_contacts(&mut c, &contacts, day_range(1, at)).await?;
    let result = json!({ "interest_total": today, "interest_yesterday": yesterday, "team_size": Value::Null, "scope_label": scope_label() });
    ctx.cache.set(key, result.clone(), TTL);
    Ok(result)
}
