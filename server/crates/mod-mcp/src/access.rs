//! Mức truy cập của TỪNG tool, khai tường minh và so với route REST tương ứng (`server/contracts/routes.json`, nguồn chân lý:
//! `docs/thanh-vien.md`). Quy tắc: truy cập bằng AI KHÔNG rộng hơn REST. Mỗi dòng ghi route REST nó phản chiếu (`mirror`); tool không có
//! route tương ứng thì ghi lý do (`why`). Test `access_khop_routes_json` kiểm mọi dòng; thêm tool mới mà quên khai ở đây thì [`of`] dừng
//! lúc đăng ký.

use crate::exec::ToolAccess;

/// Một dòng khai: tool, mức, route REST phản chiếu `(method, path)` hoặc lý do không có.
pub struct Row {
    pub tool: &'static str,
    pub access: ToolAccess,
    pub mirror: Option<(&'static str, &'static str)>,
    pub why: &'static str,
}

const fn mirror(tool: &'static str, access: ToolAccess, method: &'static str, path: &'static str) -> Row {
    Row {
        tool,
        access,
        mirror: Some((method, path)),
        why: "",
    }
}

const fn alone(tool: &'static str, access: ToolAccess, why: &'static str) -> Row {
    Row {
        tool,
        access,
        mirror: None,
        why,
    }
}

use ToolAccess::{Admin, Member};

pub const ROWS: &[Row] = &[
    mirror("list_contacts", Member, "GET", "/api/v1/contacts"),
    mirror("get_contact", Member, "GET", "/api/v1/contacts/:id"),
    mirror(
        "list_contact_activities",
        Member,
        "GET",
        "/api/v1/contacts/:contactId/activities",
    ),
    mirror("list_deals", Member, "GET", "/api/v1/deals"),
    mirror("list_my_tasks", Member, "GET", "/api/v1/kanban/cards"),
    mirror("create_contact", Member, "POST", "/api/v1/contacts"),
    mirror("add_contact_note", Member, "POST", "/api/v1/contacts/:id/notes"),
    mirror("update_contact_stage", Member, "PATCH", "/api/v1/contacts/:id"),
    mirror("assign_contact", Member, "POST", "/api/v1/contacts/:id/transfer"),
    mirror("create_task", Member, "POST", "/api/v1/kanban/cards"),
    alone(
        "search",
        Member,
        "Tìm chung khách/deal/thẻ: không có route REST tương ứng; mỗi nguồn đều ở mức Thành viên (GET /contacts, /deals, /kanban/cards)",
    ),
    alone(
        "fetch",
        Member,
        "Đọc chi tiết theo id (contact:/deal:/card:): không có route REST gộp; từng nguồn là Thành viên",
    ),
    mirror("list_leads_to_score", Member, "GET", "/api/v1/contacts"),
    mirror(
        "set_lead_intent",
        Member,
        "POST",
        "/api/v1/lead-scoring/contacts/:id/recompute",
    ),
    mirror(
        "get_dashboard_overview",
        Member,
        "GET",
        "/api/v1/reports/dashboard-overview",
    ),
    mirror("get_report", Member, "GET", "/api/v1/reports/custom/:id"),
    mirror("get_briefing_data", Member, "GET", "/api/v1/briefings/preview"),
    alone(
        "save_briefing",
        Member,
        "Lưu bản tin vào hộp thư CỦA CHÍNH người gọi; không có route REST ghi bản tin (bản tin do bộ lập lịch tạo)",
    ),
    mirror("list_crm_options", Member, "GET", "/api/v1/settings/options"),
    mirror("list_ai_activity", Member, "GET", "/api/v1/integrations/ai-actions"),
    mirror(
        "get_action_status",
        Member,
        "GET",
        "/api/v1/integrations/ai-actions/:id",
    ),
    mirror("list_interactions", Member, "GET", "/api/v1/interactions"),
    mirror("describe_schema", Member, "GET", "/api/v1/custom-objects/:key"),
    mirror("list_records", Member, "GET", "/api/v1/custom-objects/:key/records"),
    mirror("get_record", Member, "GET", "/api/v1/custom-objects/:key/records/:id"),
    mirror("find_by_code", Member, "GET", "/api/v1/refs/resolve"),
    mirror("list_screen_types", Member, "GET", "/api/v1/custom-objects/:key/views"),
    mirror("create_record", Member, "POST", "/api/v1/custom-objects/:key/records"),
    mirror(
        "update_record",
        Member,
        "PATCH",
        "/api/v1/custom-objects/:key/records/:id",
    ),
    mirror(
        "archive_record",
        Member,
        "DELETE",
        "/api/v1/custom-objects/:key/records/:id",
    ),
    mirror(
        "link_records",
        Member,
        "PATCH",
        "/api/v1/custom-objects/:key/records/:id",
    ),
    mirror("import_records", Member, "POST", "/api/v1/custom-objects/:key/records"),
    mirror(
        "list_object_templates",
        Admin,
        "GET",
        "/api/v1/custom-objects/templates",
    ),
    mirror(
        "install_object_template",
        Admin,
        "POST",
        "/api/v1/custom-objects/templates/:template/apply",
    ),
    mirror("create_objects", Admin, "POST", "/api/v1/custom-objects"),
    mirror("create_object", Admin, "POST", "/api/v1/custom-objects"),
    mirror("update_object", Admin, "PATCH", "/api/v1/custom-objects/:key"),
    mirror("add_field", Admin, "POST", "/api/v1/custom-objects/:key/fields"),
    mirror(
        "update_field",
        Admin,
        "PATCH",
        "/api/v1/custom-objects/:key/fields/:fieldKey",
    ),
    mirror(
        "archive_field",
        Admin,
        "DELETE",
        "/api/v1/custom-objects/:key/fields/:fieldKey",
    ),
    alone(
        "list_structure_versions",
        Admin,
        "Phiên bản cấu trúc chỉ có ở công cụ AI (không có route REST); là phần của quản lý cấu trúc bảng nên cùng mức Quản trị với POST /custom-objects",
    ),
    alone(
        "restore_structure_version",
        Admin,
        "Quay lui cấu trúc chỉ có ở công cụ AI; đổi cấu trúc bảng nên mức Quản trị như PATCH /custom-objects/:key",
    ),
    alone(
        "create_view",
        Admin,
        "Màn xem tuỳ biến chỉ tạo qua công cụ AI (REST chỉ có GET màn); là cấu trúc bảng nên mức Quản trị như POST /custom-objects",
    ),
    alone(
        "update_view",
        Admin,
        "Như create_view: sửa màn xem là đổi cấu trúc ⇒ Quản trị",
    ),
    alone(
        "set_menu",
        Admin,
        "Đặt menu tuỳ biến (nav_order/show_in_nav của bảng, màn) chỉ qua công cụ AI; thuộc cấu trúc bảng ⇒ Quản trị như PATCH /custom-objects/:key",
    ),
    mirror("propose_workspace", Admin, "POST", "/api/v1/setup/build"),
    mirror("setup_build", Admin, "POST", "/api/v1/setup/build"),
    mirror("complete_setup", Admin, "POST", "/api/v1/setup/complete"),
    mirror("get_setup_guide", Member, "GET", "/api/v1/setup/status"),
    mirror("list_features", Member, "GET", "/api/v1/settings/org-features"),
    mirror("set_features", Admin, "PUT", "/api/v1/settings/org-features"),
    mirror("save_crm_option", Admin, "POST", "/api/v1/settings/options"),
    mirror("get_store_settings", Member, "GET", "/api/v1/store/settings"),
    mirror("update_store_settings", Admin, "PUT", "/api/v1/store/settings"),
    mirror(
        "get_connected_channels",
        Member,
        "GET",
        "/api/v1/reports/dashboard-channels",
    ),
    mirror(
        "get_marketing_summary",
        Member,
        "GET",
        "/api/v1/reports/marketing-summary",
    ),
    mirror(
        "get_channel_limits",
        Member,
        "GET",
        "/api/v1/settings/channel-guard/alerts",
    ),
    mirror(
        "get_client_ip_status",
        Member,
        "GET",
        "/api/v1/settings/client-ip/alerts",
    ),
    mirror(
        "list_unanswered_messages",
        Member,
        "GET",
        "/api/v1/facebook/conversations",
    ),
    mirror("list_conversations", Member, "GET", "/api/v1/facebook/conversations"),
    mirror(
        "get_conversation_messages",
        Member,
        "GET",
        "/api/v1/facebook/conversations/:id/messages",
    ),
    mirror(
        "reply_to_customer",
        Member,
        "POST",
        "/api/v1/facebook/conversations/:id/messages",
    ),
    mirror(
        "save_phone_from_message",
        Member,
        "POST",
        "/api/v1/zalo-oa/threads/:id/link",
    ),
    mirror("list_facebook_comments", Member, "GET", "/api/v1/facebook/comments"),
    mirror(
        "list_facebook_comment_rules",
        Member,
        "GET",
        "/api/v1/facebook/comment-rules",
    ),
    mirror("create_comment_rule", Member, "POST", "/api/v1/facebook/comment-rules"),
    mirror(
        "update_comment_rule",
        Member,
        "PATCH",
        "/api/v1/facebook/comment-rules/:id",
    ),
    mirror(
        "test_comment_rule",
        Member,
        "POST",
        "/api/v1/facebook/comment-rules/dry-run",
    ),
    mirror("list_chat_links", Member, "GET", "/api/v1/facebook/chat-links"),
    mirror("create_chat_link", Member, "POST", "/api/v1/facebook/chat-links"),
    mirror(
        "get_page_admin_guide",
        Admin,
        "POST",
        "/api/v1/facebook/pages/:id/admin-guide",
    ),
    mirror(
        "search_facebook_page_posts",
        Member,
        "GET",
        "/api/v1/facebook/pages/:id/posts",
    ),
    mirror("list_message_flows", Member, "GET", "/api/v1/facebook/flows"),
    mirror("create_message_flow", Member, "POST", "/api/v1/facebook/flows"),
    mirror("update_message_flow", Member, "PATCH", "/api/v1/facebook/flows/:id"),
    mirror(
        "list_messenger_broadcasts",
        Member,
        "GET",
        "/api/v1/facebook/broadcasts",
    ),
    mirror(
        "send_messenger_broadcast",
        Member,
        "POST",
        "/api/v1/facebook/broadcasts/:id/send",
    ),
    mirror(
        "update_messenger_broadcast",
        Member,
        "PATCH",
        "/api/v1/facebook/broadcasts/:id",
    ),
    mirror(
        "cancel_messenger_broadcast",
        Member,
        "POST",
        "/api/v1/facebook/broadcasts/:id/cancel",
    ),
    mirror("list_social_accounts", Member, "GET", "/api/v1/social/accounts"),
    mirror(
        "enable_social_account",
        Admin,
        "POST",
        "/api/v1/social/accounts/:id/enable",
    ),
    mirror("list_social_media", Member, "GET", "/api/v1/social/media"),
    mirror("upload_social_media", Member, "POST", "/api/v1/social/media"),
    mirror("create_social_post", Member, "POST", "/api/v1/social/posts"),
    mirror("update_scheduled_post", Member, "PATCH", "/api/v1/social/posts/:id"),
    mirror(
        "reschedule_social_post",
        Member,
        "POST",
        "/api/v1/social/posts/:id/reschedule",
    ),
    mirror(
        "retry_social_post_target",
        Member,
        "POST",
        "/api/v1/social/targets/:id/retry",
    ),
    mirror(
        "cancel_scheduled_post",
        Member,
        "POST",
        "/api/v1/social/posts/:id/cancel",
    ),
    mirror("list_social_posts", Member, "GET", "/api/v1/social/posts"),
    mirror("get_social_post", Member, "GET", "/api/v1/social/posts/:id"),
    mirror("get_social_post_stats", Member, "GET", "/api/v1/social/stats"),
    mirror(
        "refresh_social_post_metrics",
        Member,
        "POST",
        "/api/v1/social/posts/:id/metrics",
    ),
    mirror("preview_social_post", Member, "POST", "/api/v1/social/posts/preview"),
    mirror("import_social_posts", Member, "POST", "/api/v1/social/posts/import"),
    mirror("save_social_draft", Member, "POST", "/api/v1/social/drafts"),
    mirror(
        "publish_social_draft",
        Member,
        "POST",
        "/api/v1/social/drafts/:id/publish",
    ),
    mirror("list_social_drafts", Member, "GET", "/api/v1/social/drafts"),
    mirror("list_queue_slots", Member, "GET", "/api/v1/social/queue/slots"),
    mirror("set_queue_slots", Member, "PUT", "/api/v1/social/queue/slots"),
    mirror("list_social_snippets", Member, "GET", "/api/v1/social/snippets"),
    mirror("save_social_snippet", Member, "POST", "/api/v1/social/snippets"),
    mirror("list_recurring_posts", Member, "GET", "/api/v1/social/recurrences"),
    mirror("create_recurring_post", Member, "POST", "/api/v1/social/recurrences"),
    mirror(
        "update_recurring_post",
        Member,
        "PATCH",
        "/api/v1/social/recurrences/:id",
    ),
    mirror(
        "set_recurring_post_active",
        Member,
        "POST",
        "/api/v1/social/recurrences/:id/pause",
    ),
    mirror("list_my_orgs", Member, "GET", "/api/v1/orgs"),
    mirror("get_org", Member, "GET", "/api/v1/org"),
    mirror("get_service_plan", Member, "GET", "/api/v1/org"),
    mirror("create_org", Member, "POST", "/api/v1/orgs"),
    mirror("update_org", Admin, "PATCH", "/api/v1/org"),
    mirror("list_org_members", Member, "GET", "/api/v1/org/members"),
    mirror("update_org_member_role", Admin, "PATCH", "/api/v1/org/members/:uid"),
    mirror("list_org_invitations", Admin, "GET", "/api/v1/org/invitations"),
    mirror("invite_org_members", Admin, "POST", "/api/v1/org/invitations"),
    mirror(
        "resend_org_invitation",
        Admin,
        "POST",
        "/api/v1/org/invitations/:id/resend",
    ),
    mirror("auth_login_methods", Member, "GET", "/api/v1/auth/me"),
];

/// Mức của tool `name`; tool chưa khai ⇒ dừng (khai ở [`ROWS`] cùng route REST phản chiếu).
pub fn of(name: &str) -> ToolAccess {
    ROWS.iter()
        .find(|r| r.tool == name)
        .unwrap_or_else(|| panic!("tool `{name}` chưa khai mức truy cập ở access::ROWS"))
        .access
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    /// Mức của route REST theo `routes.json`.
    fn route_access(routes: &serde_json::Value, method: &str, path: &str) -> Option<String> {
        routes["routes"].as_array()?.iter().find_map(|r| {
            (r["method"] == method && r["path"] == path).then(|| r["access"].as_str().unwrap_or("").to_owned())
        })
    }

    #[test]
    fn access_khop_routes_json() {
        let routes: serde_json::Value =
            serde_json::from_str(include_str!("../../../contracts/routes.json")).expect("routes.json hợp lệ");
        for r in ROWS {
            match r.mirror {
                Some((method, path)) => {
                    let want = route_access(&routes, method, path)
                        .unwrap_or_else(|| panic!("{}: không có route {method} {path} trong routes.json", r.tool));
                    assert_eq!(
                        r.access.as_str(),
                        want,
                        "{}: mức tool khác route {method} {path}",
                        r.tool
                    );
                }
                None => assert!(r.why.len() > 20, "{}: tool không có route REST phải ghi lý do", r.tool),
            }
        }
    }

    #[test]
    fn moi_tool_cua_hop_dong_va_hanh_dong_deu_da_khai() {
        let declared: BTreeSet<&str> = ROWS.iter().map(|r| r.tool).collect();
        assert_eq!(declared.len(), ROWS.len(), "tool khai trùng");
        let frozen = crate::frozen::Frozen::embedded();
        for n in frozen.names().iter() {
            assert!(
                declared.contains(n.as_str()),
                "tool {n} của hợp đồng chưa khai mức truy cập"
            );
        }
        for a in crate::actions::all() {
            assert!(declared.contains(a.name), "hành động {} chưa khai mức truy cập", a.name);
        }
        for a in crate::tools::social_act::all() {
            assert!(declared.contains(a.name), "hành động {} chưa khai mức truy cập", a.name);
        }
        // Không khai thừa tool không tồn tại trong hợp đồng.
        let names: BTreeSet<String> = frozen.names().iter().cloned().collect();
        for r in ROWS {
            assert!(names.contains(r.tool), "{} không có trong hợp đồng", r.tool);
        }
    }
}
