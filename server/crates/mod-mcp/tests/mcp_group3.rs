//! Nhóm tool hộp thư và tổ chức/thành viên/lời mời so với hợp đồng đóng băng, không cần DB: đủ tool, không có tool mật khẩu hay tool
//! phá huỷ (xoá/thu hồi/rời/chuyển chủ/đổi tổ chức), tool ghi không đánh dấu chỉ-đọc, kiểm đối số bằng chính schema đó.

use mod_mcp::frozen::{Frozen, TOOLS_JSON};
use serde_json::{Value, json};

const INBOX: [&str; 4] = [
    "list_unanswered_messages",
    "list_conversations",
    "get_conversation_messages",
    "reply_to_customer",
];
const INVITES: [&str; 9] = [
    "list_my_orgs",
    "get_org",
    "create_org",
    "update_org",
    "list_org_members",
    "update_org_member_role",
    "list_org_invitations",
    "invite_org_members",
    "resend_org_invitation",
];
const WRITES: [&str; 6] = [
    "reply_to_customer",
    "create_org",
    "update_org",
    "update_org_member_role",
    "invite_org_members",
    "resend_org_invitation",
];
/// Thao tác phá huỷ hoặc chỉ có nghĩa với phiên đăng nhập: cố ý KHÔNG có tool.
const FORBIDDEN: [&str; 9] = [
    "delete_org",
    "remove_org_member",
    "revoke_org_invitation",
    "cancel_invitation",
    "leave_org",
    "transfer_org_owner",
    "switch_org",
    "list_invitations",
    "create_invitation",
];

fn tools() -> Vec<Value> {
    let v: Value = serde_json::from_str(TOOLS_JSON).expect("tools.json hợp lệ");
    v["tools"].as_array().expect("tools là mảng").clone()
}

fn find(name: &str) -> Value {
    tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .unwrap_or_else(|| panic!("hợp đồng thiếu tool {name}"))
}

#[test]
fn du_bay_tool_va_khong_co_tool_mat_khau() {
    let frozen = Frozen::embedded();
    for name in INBOX.iter().chain(INVITES.iter()) {
        assert!(frozen.tool(name).is_some(), "{name}");
    }
    assert_eq!(INBOX.len() + INVITES.len(), 13);
    for n in FORBIDDEN {
        assert!(frozen.tool(n).is_none(), "{n} không được có trong hợp đồng");
    }
    let secret_words = ["password", "mat_khau", "matkhau", "secret", "token"];
    for name in INBOX.iter().chain(INVITES.iter()) {
        let t = find(name);
        assert!(!secret_words.iter().any(|w| name.contains(w)), "{name}");
        let props = t["inputSchema"]["properties"].as_object().expect("properties");
        for key in props.keys() {
            assert!(
                !secret_words.iter().any(|w| key.to_lowercase().contains(w)),
                "{name}.{key}"
            );
        }
    }
    // Không tool nào trong cả hợp đồng tên có mật khẩu và không có tool xoá ở hai nhóm này.
    for t in tools() {
        let n = t["name"].as_str().unwrap_or("");
        assert!(!n.contains("password") && !n.contains("mat_khau"), "{n}");
    }
    for name in INBOX.iter().chain(INVITES.iter()) {
        assert!(!name.starts_with("delete_") && !name.starts_with("remove_"), "{name}");
    }
}

#[test]
fn chi_doc_va_ghi_theo_hop_dong() {
    for name in INBOX.iter().chain(INVITES.iter()) {
        let t = find(name);
        let read_only = t["annotations"]["readOnlyHint"].as_bool().unwrap_or(false);
        assert_eq!(read_only, !WRITES.contains(name), "{name}");
        assert_eq!(t["annotations"]["destructiveHint"], json!(false), "{name}");
    }
}

#[test]
fn doi_so_theo_schema() {
    let frozen = Frozen::embedded();
    let ok = |name: &str, args: Value| frozen.tool(name).unwrap().check_input(&args).is_ok();
    // Hộp thư.
    assert!(ok("list_unanswered_messages", json!({})));
    assert!(ok(
        "list_unanswered_messages",
        json!({ "channel": "facebook_comment", "limit": 50 })
    ));
    assert!(!ok("list_unanswered_messages", json!({ "channel": "sms" })));
    assert!(!ok("list_unanswered_messages", json!({ "limit": 51 })));
    assert!(ok(
        "list_conversations",
        json!({ "channel": "zalo_oa", "search": "Lan", "limit": 1 })
    ));
    assert!(ok(
        "list_conversations",
        json!({ "contact_id": 12, "channel": "messenger" })
    ));
    for bad in [json!(0), json!(-1), json!("12"), json!(1.5), json!(2_147_483_648_i64)] {
        assert!(!ok("list_conversations", json!({ "contact_id": bad })), "{bad}");
    }
    assert!(!ok("list_conversations", json!({ "channel": "facebook_comment" })));
    assert!(!ok("list_conversations", json!({ "search": "x".repeat(101) })));
    assert!(ok("get_conversation_messages", json!({ "id": "messenger:12" })));
    assert!(!ok("get_conversation_messages", json!({})));
    assert!(!ok("get_conversation_messages", json!({ "id": "m" })));
    assert!(ok(
        "reply_to_customer",
        json!({ "id": "zalo_oa:5", "text": "dạ chào chị" })
    ));
    assert!(ok(
        "reply_to_customer",
        json!({ "id": "facebook_comment:3", "text": "ok", "comment_mode": "private", "confirmed_by_user": "ok gửi" })
    ));
    assert!(!ok("reply_to_customer", json!({ "id": "messenger:1", "text": "" })));
    assert!(!ok(
        "reply_to_customer",
        json!({ "id": "messenger:1", "text": "x".repeat(2001) })
    ));
    assert!(!ok("reply_to_customer", json!({ "text": "thiếu id" })));
    // Tổ chức, thành viên, lời mời.
    assert!(ok("list_my_orgs", json!({})));
    assert!(ok("get_org", json!({})));
    assert!(ok("get_service_plan", json!({})));
    assert!(ok("list_org_members", json!({})));
    assert!(ok("create_org", json!({ "name": "Công ty mới" })));
    assert!(ok("create_org", json!({ "name": "A", "confirmed_by_user": "ok" })));
    assert!(!ok("create_org", json!({})));
    assert!(!ok("create_org", json!({ "name": "" })));
    assert!(ok("update_org", json!({ "name": "Tên mới" })));
    assert!(ok("update_org", json!({ "logo_url": null })));
    assert!(ok("update_org_member_role", json!({ "user_id": 5, "role": "admin" })));
    assert!(!ok("update_org_member_role", json!({ "user_id": 5, "role": "owner" })));
    assert!(!ok("update_org_member_role", json!({ "user_id": 0, "role": "member" })));
    assert!(!ok("update_org_member_role", json!({ "role": "member" })));
    assert!(ok("list_org_invitations", json!({ "all": true, "limit": 20 })));
    assert!(!ok("list_org_invitations", json!({ "limit": 201 })));
    assert!(ok(
        "invite_org_members",
        json!({ "emails": ["a@b.vn", "c@d.vn"], "role": "member" })
    ));
    assert!(!ok("invite_org_members", json!({ "emails": [], "role": "member" })));
    assert!(!ok(
        "invite_org_members",
        json!({ "emails": ["a@b.vn"], "role": "owner" })
    ));
    assert!(!ok("invite_org_members", json!({ "role": "member" })));
    assert!(ok("resend_org_invitation", json!({ "invitation_id": 7 })));
    assert!(!ok("resend_org_invitation", json!({})));
    assert!(!ok(
        "resend_org_invitation",
        json!({ "invitation_id": 2_147_483_648_i64 })
    ));
}

/// `get_service_plan` chỉ đọc và không có tool đổi gói qua MCP.
#[test]
fn goi_dich_vu_chi_doc_khong_co_tool_doi_goi() {
    let f = Frozen::embedded();
    let tools: Value = serde_json::from_str::<Value>(TOOLS_JSON).unwrap()["tools"].clone();
    let t = tools
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "get_service_plan")
        .expect("có tool get_service_plan");
    assert_eq!(t["annotations"]["readOnlyHint"], true);
    for n in [
        "set_service_plan",
        "update_service_plan",
        "change_plan",
        "delete_service_plan",
    ] {
        assert!(f.tool(n).is_none(), "{n}");
    }
}
