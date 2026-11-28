//! Module hoạt động, thương vụ và dòng tương tác (M08), chuyển từ `services/crm/src/{activities,deals,interactions}`
//! (10 endpoint):
//!
//! | Route | Hàm |
//! |---|---|
//! | `GET /contacts/:contactId/activities` | [`activities::find_by_contact`] |
//! | `GET /deals`, `GET /deals/:id` | [`deals::find_all`], [`deals::find_one`] |
//! | `POST /deals`, `PATCH /deals/:id`, `DELETE /deals/:id` | [`deals::create`], [`deals::update`], [`deals::remove`] |
//! | `GET /deals/search-sales` | [`deals::search_sales`] |
//! | `GET /interactions`, `GET /interactions/stats` | [`interactions::list`], [`interactions::stats`] |
//! | `GET /interactions/comments/:id/thread` | [`interactions::thread`] |
//!
//! Dựa trên `mod-contacts`: dùng chung [`Actor`] và ảnh chụp thương vụ cho sự kiện outbox. Cách nối giống M07: mỗi hàm nhận
//! kết nối đã gắn công ty (`&mut PgConnection` cho việc đọc, `&TenantDb` cho việc cần giao dịch), cờ che SĐT (`mask_phones`, route HTTP đặt `false`) và trả `AppError`;
//! mọi thành viên thấy/sửa toàn bộ thương vụ của tổ chức; bảng route ở [`routes`] được `trinity-bin` so với `routes.json` (K14).
//!
//! Khác bản TS có chủ đích:
//! - thông báo "được giao thương vụ" ([`deals::Created::notifications`]) tạo trong CÙNG giao dịch tạo thương vụ nhưng trong
//!   SAVEPOINT: lỗi tạo thông báo chỉ rollback phần thông báo (ghi log), thương vụ và sự kiện outbox vẫn commit; bản TS gửi
//!   sau commit và nuốt lỗi. Socket nội bộ do tầng route đẩy từ danh sách trả về (rỗng khi lỗi);
//! - công tắc tính năng của tổ chức ([`interactions::Sources`]) tính từ `OrgFeatures` do tầng route nạp (K25), không đọc
//!   `settings` ở đây.

// AppError/HttpError của kernel là kiểu lỗi chung của handler; giữ nguyên, không bọc Box.
#![allow(clippy::result_large_err, clippy::type_complexity)]

pub mod activities;
pub mod deals;
pub mod interactions;
mod nullable;
pub mod routes;

pub use mod_contacts::Actor;

use trinity_db::pg_error::app_error;
use trinity_kernel::error::{AppError, HttpError};

/// Che SĐT khi `mask` (đường AI/MCP: `Actor::mask_phones`), ngược lại giữ nguyên.
pub(crate) fn phone_view(mask: bool, phone: Option<&str>) -> Option<String> {
    if mask {
        trinity_rbac::mask_phone(phone)
    } else {
        phone.map(str::to_owned)
    }
}

#[allow(clippy::needless_pass_by_value)]
pub(crate) fn db(e: sqlx::Error) -> AppError {
    app_error(&e)
}

pub(crate) fn http(e: HttpError) -> AppError {
    AppError::Http(e)
}
