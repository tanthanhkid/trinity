//! Tổ chức, thành viên và lời mời cho AI (thay `invitation-tools.ts` cũ). Chỉ các thao tác KHÔNG phá huỷ của API tổ chức:
//!
//! - đọc: `list_my_orgs`, `get_org`, `list_org_members`, `list_org_invitations` (Admin), `auth_login_methods` (cách đăng nhập của
//!   chính người dùng);
//! - ghi (cần scope `crm.write` và lời đồng ý `confirmed_by_user` ở lần gọi thứ hai): `create_org`, `update_org` (Admin),
//!   `update_org_member_role` (Admin, chỉ `admin`/`member`), `invite_org_members` (Admin), `resend_org_invitation` (Admin).
//!
//! CỐ Ý KHÔNG CÓ tool: xoá tổ chức, xoá thành viên, thu hồi lời mời, rời tổ chức, chuyển chủ sở hữu (phá huỷ hoặc không thể
//! hoàn tác) và đổi tổ chức đang dùng (chỉ có nghĩa với phiên đăng nhập, không phải kết nối AI). Người dùng tự làm ở màn Tổ chức.
//! Không có tool mật khẩu: lời mời chỉ trả `invite_link` (token gốc hiện đúng một lần, không có khoá `token` trong kết quả).

use std::sync::Arc;

use mod_auth::org::OrgPatch;
use mod_auth::{Actor, AuthFail, AuthService};
use serde_json::{Value, json};
use trinity_auth::OrgRole;
use trinity_db::CompanyRef;
use trinity_kernel::error::AppError;

use super::confirm::is_user_confirmation;
use super::wrapped;
use crate::args::{opt_int, s};
use crate::auth::Principal;
use crate::deps::app_err;
use crate::exec::{ToolCtx, ToolError, ToolOutput};
use crate::protocol::BoxFuture;

/// Cổng tới `AuthService` và `mod-users` để `serve` truyền một `Arc<dyn …>` (test thay bằng bản giả).
pub trait OrgPort: Send + Sync {
    fn my_orgs<'a>(&'a self, company: CompanyRef, user_id: i32) -> BoxFuture<'a, Result<Value, AuthFail>>;

    fn current_org<'a>(&'a self, company: CompanyRef, role: OrgRole) -> BoxFuture<'a, Result<Value, AuthFail>>;

    fn update_org<'a>(
        &'a self,
        company: CompanyRef,
        actor: i32,
        patch: OrgPatch,
    ) -> BoxFuture<'a, Result<Value, AuthFail>>;

    fn list_invitations<'a>(
        &'a self,
        company: CompanyRef,
        pending_only: bool,
        limit: Option<i64>,
    ) -> BoxFuture<'a, Result<Value, AuthFail>>;

    fn create_invitations<'a>(
        &'a self,
        actor: &'a Actor,
        emails: &'a [String],
        role: OrgRole,
    ) -> BoxFuture<'a, Result<Value, AuthFail>>;

    fn resend_invitation<'a>(&'a self, actor: &'a Actor, id: i32) -> BoxFuture<'a, Result<Value, AuthFail>>;

    /// Cách đăng nhập của chính người dùng (#675, `GET /auth/account`).
    fn login_methods<'a>(&'a self, company: CompanyRef, user_id: i32) -> BoxFuture<'a, Result<Value, AuthFail>>;

    fn list_members<'a>(&'a self, actor: &'a mod_users::Actor) -> BoxFuture<'a, Result<Value, AppError>>;

    /// Đổi vai trò (`admin` | `member`) của một thành viên.
    fn set_member_role<'a>(
        &'a self,
        actor: &'a mod_users::Actor,
        id: i32,
        role: &'a str,
    ) -> BoxFuture<'a, Result<Value, AppError>>;
}

/// Bản cài trên `AuthService` và `mod_users::Ctx` thật.
pub struct AuthOrg {
    pub auth: Arc<AuthService>,
    pub users: Arc<mod_users::Ctx>,
}

impl OrgPort for AuthOrg {
    fn my_orgs<'a>(&'a self, company: CompanyRef, user_id: i32) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.my_orgs(company, user_id).await })
    }

    fn current_org<'a>(&'a self, company: CompanyRef, role: OrgRole) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.current_org(company, role).await })
    }

    fn update_org<'a>(
        &'a self,
        company: CompanyRef,
        actor: i32,
        patch: OrgPatch,
    ) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.update_org(company, actor, &patch).await })
    }

    fn list_invitations<'a>(
        &'a self,
        company: CompanyRef,
        pending_only: bool,
        limit: Option<i64>,
    ) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.list_invitations(company, pending_only, limit).await })
    }

    fn create_invitations<'a>(
        &'a self,
        actor: &'a Actor,
        emails: &'a [String],
        role: OrgRole,
    ) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.create_invitations(actor, emails, role).await })
    }

    fn resend_invitation<'a>(&'a self, actor: &'a Actor, id: i32) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.resend_invitation(actor, id).await })
    }

    fn login_methods<'a>(&'a self, company: CompanyRef, user_id: i32) -> BoxFuture<'a, Result<Value, AuthFail>> {
        Box::pin(async move { self.auth.account_overview(company, user_id).await })
    }

    fn list_members<'a>(&'a self, actor: &'a mod_users::Actor) -> BoxFuture<'a, Result<Value, AppError>> {
        Box::pin(async move { mod_users::members::list(&self.users, actor).await })
    }

    fn set_member_role<'a>(
        &'a self,
        actor: &'a mod_users::Actor,
        id: i32,
        role: &'a str,
    ) -> BoxFuture<'a, Result<Value, AppError>> {
        Box::pin(async move { mod_users::members::update(&self.users, actor, id, Some(role), None).await })
    }
}

fn auth_actor(p: &Principal) -> Actor {
    Actor {
        user_id: p.user_id,
        company: p.company,
        role: p.role,
    }
}

fn users_actor(p: &Principal) -> mod_users::Actor {
    mod_users::Actor {
        user_id: p.user_id,
        company: p.company,
        role: p.role,
    }
}

/// Lỗi của `mod_auth`: các mã trong `as_user` ⇒ lỗi người dùng với câu nguyên văn; còn lại giữ mã cho `failure()`.
fn auth_err(e: &AuthFail, as_user: &[u16]) -> ToolError {
    let http = e.error();
    let status = http.status();
    let message = match http.body().message {
        trinity_kernel::error::Message::One(m) => m,
        trinity_kernel::error::Message::Many(m) => m.join("; "),
    };
    if as_user.contains(&status) {
        ToolError::User(message)
    } else if status >= 500 {
        ToolError::Internal(message)
    } else {
        ToolError::Http { status, message }
    }
}

fn user(msg: &str) -> ToolError {
    ToolError::User(msg.to_owned())
}

/// Lần gọi đầu (chưa có lời đồng ý của người dùng): không ghi gì, trả bản xem trước.
fn preview(what: &str, details: Value) -> Result<ToolOutput, ToolError> {
    wrapped(&json!({
        "applied": false,
        "preview": what,
        "details": details,
        "next_step": "CHƯA THỰC HIỆN. Đưa người dùng xem nội dung trên; người dùng đồng ý thì gọi lại y hệt kèm confirmed_by_user = câu đồng ý chép nguyên văn.",
    }))
}

fn confirmed(args: &Value) -> bool {
    is_user_confirmation(s(args, "confirmed_by_user"))
}

fn parse_role(args: &Value) -> Result<OrgRole, ToolError> {
    match s(args, "role").map(str::trim) {
        Some("admin") => Ok(OrgRole::Admin),
        Some("member") => Ok(OrgRole::Member),
        _ => Err(user("role phải là admin hoặc member. / role must be admin or member.")),
    }
}

/// Gốc công khai để dựng link: phải là `http(s)://…`; bỏ dấu `/` cuối.
fn public_origin(base: &str) -> Option<String> {
    let origin = base.trim().trim_end_matches('/');
    let lower = origin.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://")).then(|| origin.to_owned())
}

/// Bỏ `token` thô khỏi một lời mời vừa tạo/gửi lại, thay bằng `invite_link` (nếu dựng được).
fn invite_view(inv: &Value, origin: Option<&str>) -> Value {
    let path = inv.get("path").and_then(Value::as_str).unwrap_or("");
    json!({
        "invitation_id": inv.get("id"),
        "email": inv.get("email"),
        "role": inv.get("role"),
        "expires_at": inv.get("expires_at"),
        "email_sent": inv.get("email_sent"),
        "invite_link": origin.map(|o| format!("{o}{path}")),
    })
}

pub(crate) fn list_my_orgs<'a>(
    port: &'a Arc<dyn OrgPort>,
    _args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let v = port
            .my_orgs(p.company, p.user_id)
            .await
            .map_err(|e| auth_err(&e, &[404]))?;
        wrapped(&json!({ "orgs": v.get("data"), "current_org_id": v.get("current_org_id") }))
    })
}

pub(crate) fn get_org<'a>(
    port: &'a Arc<dyn OrgPort>,
    _args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let v = port
            .current_org(p.company, p.role)
            .await
            .map_err(|e| auth_err(&e, &[404]))?;
        wrapped(&v)
    })
}

/// `get_service_plan`: gói dịch vụ, hạn mức và mức dùng khách của công ty hiện tại (lấy từ `service_plan` của `GET /org`).
pub(crate) fn get_service_plan<'a>(
    port: &'a Arc<dyn OrgPort>,
    _args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let v = port
            .current_org(p.company, p.role)
            .await
            .map_err(|e| auth_err(&e, &[404]))?;
        wrapped(&v.get("service_plan").cloned().unwrap_or(Value::Null))
    })
}

pub(crate) fn create_org<'a>(
    _port: &'a Arc<dyn OrgPort>,
    args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let name = s(args, "name").map(str::trim).filter(|n| !n.is_empty());
        let Some(name) = name else {
            return Err(user("name không được để trống. / name is required."));
        };
        if !confirmed(args) {
            return preview("Tạo một tổ chức mới, bạn là chủ sở hữu", json!({ "name": name }));
        }
        let db = &ctx.deps.db;
        let platform = trinity_db::platform::Platform::new(db);
        let org = trinity_db::provision::create_org(db, &platform, p.user_id, name)
            .await
            .map_err(|e| match e {
                trinity_db::provision::ProvisionError::PlanLimit(limit) => user(&limit.message()),
                other => ToolError::Internal(other.to_string()),
            })?;
        wrapped(&json!({
            "applied": true,
            "org": { "id": org.id(), "name": name },
            "next_step": "Đã tạo. Muốn làm việc trong tổ chức mới, người dùng tự chuyển tổ chức ở màn Tổ chức (kết nối AI này vẫn gắn với tổ chức hiện tại).",
        }))
    })
}

pub(crate) fn update_org<'a>(
    port: &'a Arc<dyn OrgPort>,
    args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let name = s(args, "name")
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .map(str::to_owned);
        let logo_url = match args.get("logo_url") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(u)) => Some(Some(u.clone())),
            Some(_) => {
                return Err(user(
                    "logo_url phải là chuỗi hoặc null. / logo_url must be a string or null.",
                ));
            }
        };
        if name.is_none() && logo_url.is_none() {
            return Err(user("Cần name hoặc logo_url. / name or logo_url is required."));
        }
        if !confirmed(args) {
            return preview(
                "Đổi thông tin tổ chức",
                json!({ "name": name, "logo_url": args.get("logo_url") }),
            );
        }
        let v = port
            .update_org(p.company, p.user_id, OrgPatch { name, logo_url })
            .await
            .map_err(|e| auth_err(&e, &[400, 404]))?;
        wrapped(&json!({ "applied": true, "org": v }))
    })
}

pub(crate) fn list_org_members<'a>(
    port: &'a Arc<dyn OrgPort>,
    _args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let actor = users_actor(ctx.principal);
        let v = port.list_members(&actor).await.map_err(app_err)?;
        wrapped(&v)
    })
}

pub(crate) fn update_org_member_role<'a>(
    port: &'a Arc<dyn OrgPort>,
    args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let Some(id) = opt_int(args.get("user_id")) else {
            return Err(user("user_id không hợp lệ. / Invalid user_id."));
        };
        let role = parse_role(args)?;
        if !confirmed(args) {
            return preview(
                "Đổi vai trò của một thành viên",
                json!({ "user_id": id, "role": role.as_str() }),
            );
        }
        let actor = users_actor(p);
        let v = port.set_member_role(&actor, id, role.as_str()).await.map_err(app_err)?;
        wrapped(&json!({ "applied": true, "member": v }))
    })
}

pub(crate) fn list_org_invitations<'a>(
    port: &'a Arc<dyn OrgPort>,
    args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let pending_only = args.get("all").and_then(Value::as_bool) != Some(true);
        let v = port
            .list_invitations(p.company, pending_only, opt_int(args.get("limit")).map(i64::from))
            .await
            .map_err(|e| auth_err(&e, &[]))?;
        let invitations: Vec<Value> = v
            .get("data")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|r| {
                        json!({
                            "id": r.get("id"),
                            "email": r.get("email"),
                            "role": r.get("role"),
                            "status": r.get("status"),
                            "expires_at": r.get("expires_at"),
                            "created_at": r.get("created_at"),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        wrapped(&json!({ "invitations": invitations }))
    })
}

pub(crate) fn invite_org_members<'a>(
    port: &'a Arc<dyn OrgPort>,
    args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let emails: Vec<String> = args
            .get("emails")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_owned).collect())
            .unwrap_or_default();
        if emails.is_empty() {
            return Err(user("Cần ít nhất một email. / emails is required."));
        }
        let role = parse_role(args)?;
        if !confirmed(args) {
            return preview(
                "Mời người vào tổ chức (gửi email mời, link dùng một lần, hạn 7 ngày)",
                json!({ "emails": emails, "role": role.as_str() }),
            );
        }
        let origin = public_origin(ctx.base_url);
        let v = port
            .create_invitations(&auth_actor(p), &emails, role)
            .await
            .map_err(|e| auth_err(&e, &[400, 403, 404, 409]))?;
        let invited: Vec<Value> = v
            .get("invited")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|i| invite_view(i, origin.as_deref())).collect())
            .unwrap_or_default();
        wrapped(&json!({
            "applied": true,
            "invited": invited,
            "errors": v.get("errors"),
            "next_step": "Email mời đã gửi khi email_sent = true; nếu không, đưa nguyên invite_link cho người dùng để gửi qua Zalo/Messenger. Link chỉ hiện một lần.",
        }))
    })
}

pub(crate) fn resend_org_invitation<'a>(
    port: &'a Arc<dyn OrgPort>,
    args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let Some(id) = opt_int(args.get("invitation_id")) else {
            return Err(user("invitation_id không hợp lệ. / Invalid invitation_id."));
        };
        if !confirmed(args) {
            return preview(
                "Gửi lại lời mời (link cũ chết, tạo link mới hạn 7 ngày)",
                json!({ "invitation_id": id }),
            );
        }
        let origin = public_origin(ctx.base_url);
        let v = port
            .resend_invitation(&auth_actor(p), id)
            .await
            .map_err(|e| auth_err(&e, &[403, 404, 409, 410]))?;
        wrapped(&json!({
            "applied": true,
            "invitation": invite_view(&v, origin.as_deref()),
        }))
    })
}

/// `auth_login_methods` (#675): chỉ đọc cách đăng nhập của CHÍNH người dùng đang kết nối; không có tool đổi cách đăng nhập.
pub(crate) fn auth_login_methods<'a>(
    port: &'a Arc<dyn OrgPort>,
    _args: &'a Value,
    ctx: &'a ToolCtx<'a>,
) -> BoxFuture<'a, Result<ToolOutput, ToolError>> {
    Box::pin(async move {
        let p = ctx.principal;
        let v = port
            .login_methods(p.company, p.user_id)
            .await
            .map_err(|e| auth_err(&e, &[404]))?;
        wrapped(&json!({
            "has_password": v.get("has_password"),
            "google": v.get("identities").and_then(Value::as_array).and_then(|a| {
                a.iter().find(|i| i.get("provider").and_then(Value::as_str) == Some("google")).map(|i| json!({
                    "linked": true,
                    "email": i.get("email"),
                    "linked_at": i.get("created_at"),
                }))
            }).unwrap_or_else(|| json!({ "linked": false })),
            "install": {
                "email_code_enabled": v.get("email_login_enabled"),
                "google_enabled": v.get("google_enabled"),
                "password_enabled": v.get("password_login_enabled"),
                // Cloudflare Turnstile chống spam đang bật cho màn đăng nhập/gửi mã.
                "turnstile_enabled": v.get("turnstile_enabled").and_then(Value::as_bool).unwrap_or(false),
            },
            "change_where": "Cài đặt › Hồ sơ › Cách đăng nhập",
        }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use trinity_kernel::error::HttpError;

    #[test]
    fn goc_cong_khai() {
        assert_eq!(
            public_origin("https://crm.example.test/").as_deref(),
            Some("https://crm.example.test")
        );
        assert_eq!(
            public_origin(" HTTP://localhost:3000// ").as_deref(),
            Some("HTTP://localhost:3000")
        );
        for bad in ["", "   ", "crm.example.test", "ftp://x", "/relative"] {
            assert_eq!(public_origin(bad), None, "{bad}");
        }
    }

    #[test]
    fn anh_xa_loi() {
        let conflict: AuthFail = HttpError::conflict("trùng").into();
        assert!(matches!(auth_err(&conflict, &[403, 404, 409, 410]), ToolError::User(m) if m == "trùng"));
        let forbidden: AuthFail = HttpError::forbidden("cấm").into();
        assert!(matches!(
            auth_err(&forbidden, &[404, 409]),
            ToolError::Http { status: 403, .. }
        ));
        let boom: AuthFail = HttpError::nest(500, None).into();
        assert!(matches!(auth_err(&boom, &[]), ToolError::Internal(_)));
    }

    #[test]
    fn vai_tro_chi_admin_hoac_member() {
        assert_eq!(parse_role(&json!({ "role": "admin" })).unwrap(), OrgRole::Admin);
        assert_eq!(parse_role(&json!({ "role": "member" })).unwrap(), OrgRole::Member);
        for bad in [json!({}), json!({ "role": "owner" }), json!({ "role": "x" })] {
            assert!(parse_role(&bad).is_err());
        }
    }

    #[test]
    fn link_moi_khong_lo_token() {
        let inv = json!({ "id": 3, "email": "a@b.vn", "role": "member", "token": "SECRET", "path": "/moi/SECRET" });
        let v = invite_view(&inv, Some("https://x.vn"));
        assert!(v.get("token").is_none());
        assert_eq!(v["invite_link"], "https://x.vn/moi/SECRET");
        assert!(invite_view(&inv, None)["invite_link"].is_null());
    }

    #[test]
    fn xem_truoc_khi_chua_dong_y() {
        assert!(!confirmed(&json!({})));
        assert!(!confirmed(&json!({ "confirmed_by_user": "khoan" })));
        assert!(confirmed(&json!({ "confirmed_by_user": "ok" })));
    }
}
