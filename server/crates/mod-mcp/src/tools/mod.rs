//! Tool đọc nhóm 1 (M40): `search`, `fetch`, `list_contacts`, `get_contact`, `list_contact_activities`, `list_deals`,
//! `get_dashboard_overview`, `list_my_tasks`, `list_crm_options`. Tên, mô tả và schema nằm ở hợp đồng đóng băng; ở đây chỉ có
//! scope, quyền và thân chạy. Mọi dữ liệu trả về đi qua [`crate::ai_output::wrap_data`] (SĐT luôn che) và dùng chính module nghiệp vụ
//! (cùng phạm vi quyền với giao diện web) với `Principal` đã gỡ `*.phone_full`.
//!
//! `get_report`, `get_briefing_data`, `save_briefing` nằm ở `report_briefing` (đăng ký bằng `register_report_briefing`).

pub(crate) mod act_contacts;
pub(crate) mod act_records;
pub(crate) mod act_tasks;
mod ai_activity;
mod channels;
mod confirm;
mod contacts;
mod deals;
mod fanpage;
mod fanpage_ports;
pub(crate) mod import;
mod inbox;
mod interactions;
mod lead_intent;
mod options;
pub(crate) mod org;
mod records;
mod report_briefing;
mod schema;
mod search;
mod settings;
mod setup;
mod social;
pub(crate) mod social_act;
mod social_adapters;
mod social_ports;
mod social_read;

pub use social::{SocialDeps, register_social};
pub use social_adapters::SocialAdapter;
pub use social_ports::{
    DraftOverrides, DraftPublishPort, ImportPort, MetricsPort, PortFut, PostInfra, RecurrencePort, RefreshReport,
};
pub(crate) mod structure;
pub(crate) mod template;
pub(crate) mod view_tools;
mod write;

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::Value;
use trinity_kernel::json::js_json;

use crate::actions::{self, ActionTool};
pub use channels::ChannelsDeps;
pub use inbox::InboxDeps;
pub use org::{AuthOrg, OrgPort};
pub use settings::SettingsDeps;

use crate::ai_output::wrap_data;
use crate::exec::{ToolCtx, ToolError, ToolOutput, ToolRegistry, ToolRunner, ToolSpec, admin_only};
use crate::protocol::BoxFuture;

pub use fanpage::{
    BroadcastsPort, ChatLinksPort, CommentQuery, CommentsPort, FanpagePorts, FlowsPort, PageRef, PagesPort,
    ScheduledPostsPort, register_fanpage,
};
pub use fanpage_ports::{FanpageDeps, Kick, PostsDeps, fanpage_deps};

type RunFn = for<'a> fn(&'a Value, &'a ToolCtx<'a>) -> BoxFuture<'a, Result<ToolOutput, ToolError>>;

struct Tool(RunFn);

impl ToolRunner for Tool {
    fn run<'a>(&'a self, args: &'a Value, ctx: &'a ToolCtx<'a>) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
        (self.0)(args, ctx)
    }
}

/// Kết quả có cả `structured` và văn bản JSON của nó.
pub(crate) fn done(structured: Value) -> Result<ToolOutput, ToolError> {
    Ok(ToolOutput {
        text: Some(js_json(&structured)),
        structured,
    })
}

/// `{ notice, data }` với `data` đã che SĐT/bỏ khoá nhạy cảm.
pub(crate) fn wrapped(data: &Value) -> Result<ToolOutput, ToolError> {
    done(wrap_data(data))
}

pub(crate) fn forbidden(msg: &str) -> ToolError {
    ToolError::Forbidden(msg.to_owned())
}

/// Khách còn tồn tại (chưa xoá) trong danh `ids`: mọi thành viên thấy mọi khách của tổ chức. Một truy vấn cho cả trang.
pub(crate) async fn visible_contacts(
    conn: &mut trinity_db::TenantConn,
    ids: &[Option<i32>],
) -> Result<HashSet<i32>, ToolError> {
    let want: Vec<i32> = ids
        .iter()
        .flatten()
        .copied()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if want.is_empty() {
        return Ok(HashSet::new());
    }
    let rows: Vec<(i32,)> = sqlx::query_as("SELECT id FROM contacts WHERE deleted_at IS NULL AND id = ANY($1)")
        .bind(want)
        .fetch_all(&mut **conn)
        .await
        .map_err(|e| ToolError::Internal(e.to_string()))?;
    Ok(rows.into_iter().map(|r| r.0).collect())
}

fn reg(r: &mut ToolRegistry, name: &'static str, permissions: &'static [&'static str], run: RunFn) {
    r.register(ToolSpec {
        name,
        scope: None,
        admin_only: admin_only(permissions),
        runner: Arc::new(Tool(run)),
    });
}

/// Đăng ký khung thao tác ghi (M42): 8 tool ghi (`create_contact`, `add_contact_note`, `update_contact_stage`, `assign_contact`,
/// `create_task`, `create_record`, `update_record`, `archive_record`; cần scope `crm.write`) và `get_action_status`. KHÔNG có tool xoá.
pub fn register_group3(r: &mut ToolRegistry) {
    for def in actions::all() {
        r.register(ToolSpec {
            name: def.name,
            scope: Some("crm.write"),
            admin_only: admin_only(def.permissions),
            runner: Arc::new(ActionTool(def)),
        });
    }
    reg(r, "get_action_status", &[], actions::get_action_status);
    // `complete_setup` (`setup-tools.ts`): dang_dung → da_dung, chỉ người dựng được cấu trúc, cần scope ghi.
    r.register(ToolSpec {
        name: "complete_setup",
        scope: Some("crm.write"),
        admin_only: true,
        runner: Arc::new(Tool(setup::complete_setup)),
    });
}

/// Tool giữ trạng thái riêng của nhóm (`S`): thân chạy nhận `&S` ngoài `args` và `ctx`.
struct StateTool<S> {
    state: Arc<S>,
    run: for<'a> fn(&'a S, &'a Value, &'a ToolCtx<'a>) -> BoxFuture<'a, Result<ToolOutput, ToolError>>,
}

impl<S: Send + Sync + 'static> ToolRunner for StateTool<S> {
    fn run<'a>(&'a self, args: &'a Value, ctx: &'a ToolCtx<'a>) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
        (self.run)(&*self.state, args, ctx)
    }
}

fn reg_state<S: Send + Sync + 'static>(
    r: &mut ToolRegistry,
    state: &Arc<S>,
    name: &'static str,
    scope: Option<&'static str>,
    permissions: &'static [&'static str],
    run: for<'a> fn(&'a S, &'a Value, &'a ToolCtx<'a>) -> BoxFuture<'a, Result<ToolOutput, ToolError>>,
) {
    r.register(ToolSpec {
        name,
        scope,
        admin_only: admin_only(permissions),
        runner: Arc::new(StateTool {
            state: state.clone(),
            run,
        }),
    });
}

/// Đăng ký 5 tool hộp thư (`list_unanswered_messages`, `list_conversations`, `get_conversation_messages`, `reply_to_customer`,
/// `save_phone_from_message`) và 10 tool tổ chức (xem `org.rs`: `list_my_orgs`, `get_org`, `create_org`, `update_org`,
/// `list_org_members`, `update_org_member_role`, `list_org_invitations`, `invite_org_members`, `resend_org_invitation`,
/// `auth_login_methods`). Không có tool xoá, thu hồi, rời, chuyển chủ hay mật khẩu. Tool ghi cần scope `crm.write`.
pub fn register_inbox_invitations(r: &mut ToolRegistry, inbox: Arc<InboxDeps>, org: Arc<dyn OrgPort>) {
    let org = Arc::new(org);
    reg_state(
        r,
        &inbox,
        "list_unanswered_messages",
        None,
        &["integrations.webhooks"],
        inbox::list_unanswered_messages,
    );
    reg_state(
        r,
        &inbox,
        "list_conversations",
        None,
        &["integrations.webhooks"],
        inbox::list_conversations,
    );
    reg_state(
        r,
        &inbox,
        "get_conversation_messages",
        None,
        &["integrations.webhooks"],
        inbox::get_conversation_messages,
    );
    reg_state(
        r,
        &inbox,
        "reply_to_customer",
        Some("crm.write"),
        &["integrations.webhooks"],
        inbox::reply_to_customer,
    );
    reg_state(
        r,
        &inbox,
        "save_phone_from_message",
        Some("crm.write"),
        &["contacts.update"],
        inbox::save_phone_from_message,
    );
    let admin: &'static [&'static str] = &["org.manage"];
    for (name, scope, perms, run) in [
        ("list_my_orgs", None, &[][..], org::list_my_orgs as OrgRun),
        ("get_org", None, &[][..], org::get_org as OrgRun),
        ("create_org", Some("crm.write"), &[][..], org::create_org as OrgRun),
        ("update_org", Some("crm.write"), admin, org::update_org as OrgRun),
        ("list_org_members", None, &[][..], org::list_org_members as OrgRun),
        (
            "update_org_member_role",
            Some("crm.write"),
            admin,
            org::update_org_member_role as OrgRun,
        ),
        ("list_org_invitations", None, admin, org::list_org_invitations as OrgRun),
        (
            "invite_org_members",
            Some("crm.write"),
            admin,
            org::invite_org_members as OrgRun,
        ),
        (
            "resend_org_invitation",
            Some("crm.write"),
            admin,
            org::resend_org_invitation as OrgRun,
        ),
        // #675: chỉ đọc, của chính người dùng ⇒ không đòi quyền, không cần crm.write.
        ("auth_login_methods", None, &[][..], org::auth_login_methods as OrgRun),
    ] {
        reg_state(r, &org, name, scope, perms, run);
    }
}

type OrgRun =
    for<'a> fn(&'a Arc<dyn OrgPort>, &'a Value, &'a ToolCtx<'a>) -> BoxFuture<'a, Result<ToolOutput, ToolError>>;

/// 14 tool GHI của nhóm 3 (M43; cấu trúc, màn xem, mẫu, nhập liệu) nay là `ActionDef` của khung đề xuất/duyệt M42 và được đăng ký
/// cùng 8 tool ghi khác trong [`register_group3`] (qua `actions::all()`): chạy ngay theo quyền người dùng, hoặc thành đề xuất chờ
/// duyệt khi bật "Yêu cầu duyệt thay đổi do AI". Hàm này giữ lại cho nơi gọi cũ và KHÔNG đăng ký gì thêm (đăng ký hai lần sẽ trùng tên).
pub fn register_structure(_r: &mut ToolRegistry) {}

/// Đăng ký 9 tool đọc của nhóm 2 (M41) vào `r`: `get_setup_guide`, `describe_schema`, `list_records`, `get_record`,
/// `find_by_code`, `list_object_templates`, `list_screen_types`, `list_structure_versions`, `list_features`.
pub fn register_group2(r: &mut ToolRegistry) {
    reg(r, "get_setup_guide", &[], setup::get_setup_guide);
    reg(r, "describe_schema", &[], schema::describe_schema);
    reg(r, "list_records", &[], records::list_records);
    reg(r, "get_record", &[], records::get_record);
    reg(r, "find_by_code", &[], records::find_by_code);
    reg(
        r,
        "list_object_templates",
        &["custom_objects.manage"],
        schema::list_object_templates,
    );
    reg(r, "list_screen_types", &[], schema::list_screen_types);
    reg(
        r,
        "list_structure_versions",
        &["custom_objects.manage"],
        schema::list_structure_versions,
    );
    reg(r, "list_features", &[], setup::list_features);
}

/// Đăng ký 13 tool của nhóm 1 vào `r`: 9 tool đọc lõi cùng `list_leads_to_score`, `set_lead_intent` (ghi ý định mua của lead, cần scope
/// `crm.write`; không có tool xoá), `list_ai_activity` và `list_interactions`.
pub fn register_group1(r: &mut ToolRegistry) {
    reg(r, "search", &[], search::search);
    reg(r, "fetch", &[], search::fetch);
    reg(r, "list_contacts", &["contacts.view"], contacts::list_contacts);
    reg(r, "get_contact", &["contacts.view"], contacts::get_contact);
    reg(
        r,
        "list_contact_activities",
        &["contacts.view"],
        contacts::list_contact_activities,
    );
    reg(r, "list_deals", &["deals.view"], deals::list_deals);
    reg(
        r,
        "get_dashboard_overview",
        &["reports.overview"],
        deals::dashboard_overview,
    );
    reg(r, "list_my_tasks", &["kanban.view"], deals::my_tasks);
    reg(r, "list_crm_options", &[], options::list_crm_options);
    reg(
        r,
        "list_leads_to_score",
        &["contacts.view"],
        lead_intent::list_leads_to_score,
    );
    r.register(ToolSpec {
        name: "set_lead_intent",
        scope: Some("crm.write"),
        admin_only: false,
        runner: Arc::new(Tool(lead_intent::set_lead_intent)),
    });
    reg(r, "list_ai_activity", &[], ai_activity::list_ai_activity);
    reg(r, "list_interactions", &[], interactions::list_interactions);
}

/// Đăng ký 3 tool đọc về kênh: `get_connected_channels`, `get_channel_limits`, `get_client_ip_status`. Quyền như route tương ứng:
/// `get_client_ip_status` cần `settings.integrations`; `get_channel_limits` mở cho mọi người (người không có `settings.features`
/// chỉ thấy cảnh báo); `get_connected_channels` lọc nhóm kênh theo quyền ngay trong hàm báo cáo.
pub fn register_channels(r: &mut ToolRegistry, deps: Arc<ChannelsDeps>) {
    reg_state(
        r,
        &deps,
        "get_connected_channels",
        None,
        &[],
        channels::get_connected_channels,
    );
    reg_state(r, &deps, "get_channel_limits", None, &[], channels::get_channel_limits);
    reg_state(
        r,
        &deps,
        "get_client_ip_status",
        None,
        &["settings.integrations"],
        channels::get_client_ip_status,
    );
}

/// Đăng ký 3 tool báo cáo và bản tin: `get_report` (đọc, báo cáo tuỳ chỉnh theo phạm vi xem của bảng nguồn), `get_briefing_data` (đọc,
/// `reports.overview`) và `save_briefing` (ghi bản tin của CHÍNH người gọi, `reports.overview`, scope `crm.write`). Không có tool xoá.
pub fn register_report_briefing(r: &mut ToolRegistry) {
    reg(r, "get_report", &[], report_briefing::get_report);
    reg(
        r,
        "get_briefing_data",
        &["reports.overview"],
        report_briefing::get_briefing_data,
    );
    r.register(ToolSpec {
        name: "save_briefing",
        scope: Some("crm.write"),
        admin_only: false,
        runner: Arc::new(Tool(report_briefing::save_briefing)),
    });
}

/// Đăng ký 4 tool cài đặt (M06/M56): `set_features`, `save_crm_option`, `get_store_settings`, `update_store_settings`. Quyền như route
/// tương ứng (`settings.features`, `contacts.catalog`, `pos.manage`); ba tool ghi cần scope `crm.write`. Không có tool xoá.
pub fn register_settings(r: &mut ToolRegistry, d: Arc<SettingsDeps>) {
    settings::register(r, d);
}
