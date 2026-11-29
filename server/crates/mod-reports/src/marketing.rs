//! `GET /reports/marketing-summary`: số liệu tóm tắt của trung tâm Marketing (web `/marketing`, tool AI `get_marketing_summary`).
//!
//! Một lần đọc gom các con số mà các danh sách sẵn có không đếm được: bài đã lên lịch trong kỳ, khách mới theo kênh và Page
//! (`contacts.source_channel` + `source_page_id`, #694), lượt gửi hàng loạt đang chạy, số luật/kịch bản/link đang bật. Kỳ là tuần
//! này (thứ Hai 00:00 tới thứ Hai kế, giờ VN) hoặc tháng này. Mọi thành viên thấy số của cả tổ chức (RLS cô lập tổ chức). Chỉ đọc.

use chrono::{DateTime, Datelike, Duration, NaiveTime, Utc};
use serde_json::{Value, json};
use trinity_kernel::error::HttpError;
use trinity_kernel::vn_time::{vn_date, vn_to_utc};

use crate::period::{VnRange, month_range};
use crate::{Actor, Ctx, R, db, iso, now};

/// Kỳ của báo cáo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MarketingPeriod {
    Week,
    Month,
}

impl MarketingPeriod {
    /// `None`/rỗng ⇒ tuần; giá trị lạ ⇒ 400.
    pub fn parse(v: Option<&str>) -> R<Self> {
        match v.map(str::trim).filter(|s| !s.is_empty()) {
            None | Some("week") => Ok(Self::Week),
            Some("month") => Ok(Self::Month),
            Some(_) => Err(HttpError::bad_request("period phải là week hoặc month").into()),
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Week => "week",
            Self::Month => "month",
        }
    }
}

/// Tuần VN chứa `at`: thứ Hai 00:00 tới thứ Hai kế.
pub fn week_range(at: DateTime<Utc>) -> VnRange {
    let d = vn_date(at);
    let monday = d - Duration::days(i64::from(d.weekday().num_days_from_monday()));
    let start = vn_to_utc(monday, NaiveTime::MIN);
    VnRange {
        start,
        end: start + Duration::days(7),
    }
}

fn range_of(p: MarketingPeriod, at: DateTime<Utc>) -> VnRange {
    match p {
        MarketingPeriod::Week => week_range(at),
        MarketingPeriod::Month => month_range(0, at),
    }
}

/// Dòng gom khách mới: kênh, `facebook_pages.id`, tên Page, số khách.
type SourceRow = (Option<String>, Option<i32>, Option<String>, i64);

/// Một số đếm; `range` có ⇒ bind `$1`, `$2` là đầu/cuối kỳ.
async fn count(c: &mut sqlx::PgConnection, sql: &'static str, range: Option<VnRange>) -> R<i64> {
    let q = sqlx::query_scalar::<_, i64>(sql);
    let q = match range {
        Some(r) => q.bind(r.start).bind(r.end),
        None => q,
    };
    q.fetch_one(&mut *c).await.map_err(db)
}

pub async fn get(ctx: &Ctx, actor: &Actor, period: MarketingPeriod) -> R<Value> {
    get_at(ctx, actor, period, now()).await
}

pub async fn get_at(ctx: &Ctx, actor: &Actor, period: MarketingPeriod, at: DateTime<Utc>) -> R<Value> {
    let r = range_of(period, at);
    let mut c = ctx.conn(actor.company).await?;
    let posts_scheduled = count(
        &mut c,
        "SELECT count(*) FROM social_posts WHERE scheduled_at >= $1 AND scheduled_at < $2 AND status <> 'cancelled'",
        Some(r),
    )
    .await?;
    let posts_failed = count(
        &mut c,
        "SELECT count(*) FROM social_posts WHERE status IN ('failed', 'partial')
           AND COALESCE(scheduled_at, created_at) >= $1 AND COALESCE(scheduled_at, created_at) < $2",
        Some(r),
    )
    .await?;
    let drafts = count(&mut c, "SELECT count(*) FROM social_drafts WHERE post_id IS NULL", None).await?;
    let broadcasts_running = count(
        &mut c,
        "SELECT count(*) FROM facebook_broadcasts WHERE status IN ('sending', 'scheduled')",
        None,
    )
    .await?;
    let comment_rules = count(
        &mut c,
        "SELECT count(*) FROM facebook_comment_rules WHERE is_active AND mode = 'live'",
        None,
    )
    .await?;
    let comment_rules_test = count(
        &mut c,
        "SELECT count(*) FROM facebook_comment_rules WHERE is_active AND mode <> 'live'",
        None,
    )
    .await?;
    let flows = count(&mut c, "SELECT count(*) FROM facebook_flows WHERE is_active", None).await?;
    let (chat_links, chat_link_clicks): (i64, i64) =
        sqlx::query_as("SELECT count(*), COALESCE(sum(clicks), 0)::bigint FROM facebook_chat_links WHERE is_active")
            .fetch_one(&mut *c)
            .await
            .map_err(db)?;
    let pages_without_rules = count(
        &mut c,
        "SELECT count(*) FROM facebook_pages p WHERE p.is_active AND NOT EXISTS (
           SELECT 1 FROM facebook_comment_rules r WHERE r.is_active AND (r.page_id IS NULL OR r.page_id = p.page_id))",
        None,
    )
    .await?;
    let rows: Vec<SourceRow> = sqlx::query_as(
        "SELECT c.source_channel, CASE WHEN c.source_channel = 'facebook' THEN c.source_page_id END,
                CASE WHEN c.source_channel = 'facebook' THEN fp.name END, count(*)
           FROM contacts c LEFT JOIN facebook_pages fp ON fp.id = c.source_page_id
          WHERE c.deleted_at IS NULL AND c.created_at >= $1 AND c.created_at < $2
          GROUP BY 1, 2, 3 ORDER BY 4 DESC, 1 NULLS LAST, 2 NULLS LAST",
    )
    .bind(r.start)
    .bind(r.end)
    .fetch_all(&mut *c)
    .await
    .map_err(db)?;
    Ok(summary_json(
        period,
        r,
        Counts {
            posts_scheduled,
            posts_failed,
            drafts,
            broadcasts_running,
            comment_rules,
            comment_rules_test,
            flows,
            chat_links,
            chat_link_clicks,
            pages_without_rules,
        },
        &rows,
    ))
}

struct Counts {
    posts_scheduled: i64,
    posts_failed: i64,
    drafts: i64,
    broadcasts_running: i64,
    comment_rules: i64,
    comment_rules_test: i64,
    flows: i64,
    chat_links: i64,
    chat_link_clicks: i64,
    pages_without_rules: i64,
}

fn summary_json(period: MarketingPeriod, r: VnRange, k: Counts, rows: &[SourceRow]) -> Value {
    let total: i64 = rows.iter().map(|x| x.3).sum();
    let from_pages: i64 = rows
        .iter()
        .filter(|x| x.0.as_deref() == Some("facebook"))
        .map(|x| x.3)
        .sum();
    let by_source: Vec<Value> = rows
        .iter()
        .map(|(ch, page, name, n)| json!({ "channel": ch.as_deref().unwrap_or("other"), "page_id": page, "name": name, "count": n }))
        .collect();
    json!({
        "period": period.key(),
        "from": iso(r.start),
        "to": iso(r.end),
        "posts_scheduled": k.posts_scheduled,
        "posts_failed": k.posts_failed,
        "drafts": k.drafts,
        "broadcasts_running": k.broadcasts_running,
        "new_contacts": total,
        "new_contacts_from_pages": from_pages,
        "by_source": by_source,
        "automations": {
            "comment_rules": k.comment_rules,
            "comment_rules_test": k.comment_rules_test,
            "flows": k.flows,
            "chat_links": k.chat_links,
            "chat_link_clicks": k.chat_link_clicks,
        },
        "pages_without_rules": k.pages_without_rules,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn tuan_bat_dau_thu_hai_gio_vn() {
        // Chủ nhật 29/11/2026 23:30 giờ VN ⇒ tuần từ thứ Hai 23/11.
        let r = week_range(at("2026-11-29T16:30:00Z"));
        assert_eq!(iso(r.start), "2026-11-22T17:00:00.000Z");
        assert_eq!(iso(r.end), "2026-11-29T17:00:00.000Z");
        // Thứ Hai 30/11 00:10 giờ VN ⇒ tuần mới.
        assert_eq!(
            iso(week_range(at("2026-11-29T17:10:00Z")).start),
            "2026-11-29T17:00:00.000Z"
        );
    }

    #[test]
    fn ky_hop_le() {
        assert_eq!(MarketingPeriod::parse(None).unwrap(), MarketingPeriod::Week);
        assert_eq!(MarketingPeriod::parse(Some("")).unwrap(), MarketingPeriod::Week);
        assert_eq!(MarketingPeriod::parse(Some("month")).unwrap(), MarketingPeriod::Month);
        assert!(MarketingPeriod::parse(Some("year")).is_err());
    }

    #[test]
    fn gom_khach_theo_kenh_va_page() {
        let r = week_range(at("2026-11-25T03:00:00Z"));
        let rows = vec![
            (Some("facebook".to_owned()), Some(3), Some("AiiLab".to_owned()), 5),
            (None, None, None, 4),
            (Some("zalo_oa".to_owned()), None, None, 2),
            (Some("facebook".to_owned()), Some(4), Some("AiiCafe".to_owned()), 1),
        ];
        let k = Counts {
            posts_scheduled: 2,
            posts_failed: 0,
            drafts: 1,
            broadcasts_running: 1,
            comment_rules: 1,
            comment_rules_test: 0,
            flows: 0,
            chat_links: 1,
            chat_link_clicks: 9,
            pages_without_rules: 1,
        };
        let v = summary_json(MarketingPeriod::Week, r, k, &rows);
        assert_eq!(v["new_contacts"], 12);
        assert_eq!(v["new_contacts_from_pages"], 6);
        assert_eq!(
            v["by_source"][1],
            json!({ "channel": "other", "page_id": null, "name": null, "count": 4 })
        );
        assert_eq!(v["by_source"][0]["name"], "AiiLab");
        assert_eq!(v["automations"]["chat_link_clicks"], 9);
        assert_eq!(v["period"], "week");
    }
}
