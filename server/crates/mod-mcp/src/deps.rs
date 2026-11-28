//! Phụ thuộc của các tool: DB, ngữ cảnh báo cáo; dựng `Actor` của từng module từ [`Principal`]. Mọi `Actor` do đây dựng đặt
//! `mask_phones: true` (AI luôn thấy SĐT đã che) và `is_admin` theo vai trò trong tổ chức.

use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use trinity_db::{CompanyRef, Db, TenantConn};
use trinity_kernel::error::AppError;

use crate::auth::Principal;
use crate::exec::ToolError;

pub struct ToolDeps {
    pub db: Db,
    pub reports: Arc<mod_reports::Ctx>,
    /// Phụ thuộc đăng đa kênh (M44a): các thao tác ghi đi qua khung duyệt (`actions`, kể cả khi người dùng duyệt trên web) chỉ có
    /// `ToolDeps` nên lấy dịch vụ bài/nháp/hàng đợi từ đây. `None` ⇒ máy chủ chưa có tính năng. Nên là CÙNG `Arc` đã đưa cho
    /// `register_social`.
    pub social: Option<Arc<crate::tools::SocialDeps>>,
}

/// `AppError` → lỗi tool theo nhánh của `failure()` bản TS: 404 ⇒ không thấy/ngoài phạm vi, 403 ⇒ từ chối, <500 ⇒ "Yêu cầu không
/// hợp lệ", còn lại ⇒ lỗi hệ thống.
pub fn app_err(e: AppError) -> ToolError {
    let (status, body) = e.response(true);
    let message = match body.message {
        trinity_kernel::error::Message::One(s) => s,
        trinity_kernel::error::Message::Many(m) => m.join("; "),
    };
    match status {
        404 => ToolError::NotFound,
        s => ToolError::Http { status: s, message },
    }
}

/// Struct Serialize → `Value` (không dùng `to_value`: lint `json-value`).
pub fn to_json<T: Serialize>(t: &T) -> Result<Value, ToolError> {
    let s = serde_json::to_string(t).map_err(|e| ToolError::Internal(e.to_string()))?;
    serde_json::from_str(&s).map_err(|e| ToolError::Internal(e.to_string()))
}

impl ToolDeps {
    pub async fn conn(&self, company: CompanyRef) -> Result<TenantConn, ToolError> {
        let t = self
            .db
            .tenant(company)
            .await
            .map_err(|e| ToolError::Internal(e.to_string()))?;
        t.acquire().await.map_err(|e| ToolError::Internal(e.to_string()))
    }

    pub fn report_actor(&self, p: &Principal) -> mod_reports::Actor {
        mod_reports::Actor {
            user_id: p.user_id,
            company: p.company,
            is_admin: p.is_admin(),
            mask_phones: true,
        }
    }

    /// Người gọi cho module kanban: mọi thành viên thấy mọi board và thẻ; SĐT khách trên thẻ luôn che.
    pub fn kanban_actor(&self, p: &Principal) -> mod_kanban::Actor {
        mod_kanban::Actor {
            user_id: p.user_id,
            is_admin: p.is_admin(),
            access: mod_kanban::Access {
                can_manage_boards: true,
                role_ids: Vec::new(),
            },
            mask_phones: true,
        }
    }

    /// Người gọi cho module khách hàng (SĐT luôn che).
    pub fn contacts_actor(&self, p: &Principal) -> mod_contacts::Actor {
        mod_contacts::Actor {
            user_id: p.user_id,
            is_admin: p.is_admin(),
            email: Some(p.email.clone()),
            mask_phones: true,
        }
    }
}

/// Ngữ cảnh và người gọi của các module bảng tuỳ biến, dựng thẳng từ `db` (không thêm trường vào `ToolDeps`).
impl ToolDeps {
    pub fn custom_ctx(&self) -> mod_custom::Ctx {
        mod_custom::Ctx { db: self.db.clone() }
    }

    pub fn custom_actor(&self, p: &Principal) -> mod_custom::Actor {
        mod_custom::Actor {
            user_id: p.user_id,
            company: p.company,
            is_admin: p.is_admin(),
            mask_phones: true,
        }
    }

    pub fn setup_ctx(&self) -> mod_setup::Ctx {
        mod_setup::Ctx::new(self.db.clone())
    }

    pub fn setup_actor(&self, p: &Principal) -> mod_setup::Actor {
        mod_setup::Actor {
            user_id: p.user_id,
            company: p.company,
            is_admin: p.is_admin(),
        }
    }

    /// Ngữ cảnh công ty của `mod-settings` (gói mặc định theo công ty chỉ có nghĩa ở chế độ nhiều công ty).
    pub fn settings_ctx(&self, p: &Principal) -> mod_settings::Ctx {
        mod_settings::Ctx {
            company_id: Some(p.company.id()),
        }
    }
}
