//! Module khách hàng (M07), chuyển từ `services/crm/src/contacts` (14 endpoint `/api/v1/contacts`) + ghi chú khách (Ánh xanh):
//!
//! | Route | Hàm |
//! |---|---|
//! | `GET /contacts` | [`list::find_all`] |
//! | `GET /contacts/export` | [`export::export_xlsx`] |
//! | `GET /contacts/search` | [`read::search`] |
//! | `GET /contacts/assignable-users` | [`read::assignable_users`] |
//! | `GET /contacts/assignable-sales` | [`transfer::assignable_sales`] |
//! | `POST /contacts/bulk-transfer`, `POST /contacts/:id/transfer` | [`transfer::bulk_transfer`], [`transfer::transfer`] |
//! | `GET /contacts/recent`, `POST /contacts/:id/viewed` | [`recent::list_recent`], [`recent::record_view`] |
//! | `GET /contacts/:id` | [`read::find_by_id`] |
//! | `POST /contacts`, `PATCH /contacts/:id` | [`write::create`], [`write::update`] |
//! | `DELETE /contacts/:id`, `POST /contacts/:id/restore` | [`write::remove`], [`write::restore`] |
//! | `POST /contacts/:id/notes` (ghi chú vào dòng thời gian, chung lõi với tool MCP `add_contact_note`) | [`notes::add_note`] |
//! | `DELETE /contacts/:id/notes/:noteId` (Hoàn tác ghi chú: người vừa ghi, trong 10 giây; không có tool MCP) | [`notes::revoke_note`] |
//!
//! Mỗi hàm nhận kết nối đã gắn công ty (`&mut PgConnection` cho việc đọc, `&TenantDb` cho việc cần giao dịch), [`Actor`]
//! (người gọi; mọi thành viên tổ chức thấy và sửa toàn bộ khách của tổ chức, không còn phạm vi chủ sở hữu), và trả
//! `AppError` của K05, nên tầng route chỉ còn: guard + extractor K15 → hàm ở đây → JSON.
//! Bảng route (`specs`, 16 route) và `api_router` nằm ở [`routes`]; `trinity-bin` khai vào `declared_routes` và mount ở `serve`.
//!
//! Khác bản TS có chủ đích:
//! - thông báo "được giao thương vụ" ([`write::Created::notifications`]) ghi trong CÙNG giao dịch tạo khách (K36 chạy trong
//!   savepoint nên lỗi gửi tin không làm hỏng việc tạo); bản TS gửi sau commit. Socket nội bộ do tầng route đẩy từ danh
//!   sách trả về;
//! - việc dọn bản ghi mẫu sau khi có khách thật đầu tiên (`SampleRecordsService.purgeIfReal`), xoá cache dashboard, đồng bộ
//!   thẻ @ và đẩy socket thuộc module khác: tầng route gọi [`routes::Hooks`] (do `serve` cài) sau [`write::create`] (hàm trả
//!   `Created`) và các thao tác ghi khác, và gọi [`list::CountCache::invalidate_with`] sau khi tạo, xoá, khôi phục;
//! - cache đếm tổng của danh sách ([`list::CountCache`]) nằm trong RAM từng tiến trình, như `ReadCache` của TS; ghi thì phát
//!   `NOTIFY cache` (`p` = `crm:contacts:count:`) và `serve` chuyển tin của tiến trình khác vào
//!   [`list::CountCache::on_sync_event`] (G12b); mất kết nối ⇒ xoá hết, TTL 60 giây là lưới an toàn.

// AppError/HttpError của kernel là kiểu lỗi chung của handler; giữ nguyên, không bọc Box.
#![allow(clippy::result_large_err, clippy::type_complexity)]

/// Biểu thức SQL nhãn nguồn hiển thị (`c` = contacts, `so` = setting_options của `source_id`): khách đến từ Page Facebook thành
/// `Facebook · <Tên Page>`, từ Zalo OA thành `Zalo OA`, còn lại là nhãn nguồn. Tên Page lấy bằng join nên đổi tên là đổi theo.
pub const SOURCE_LABEL_SQL: &str = "COALESCE(CASE c.source_channel
    WHEN 'facebook' THEN (SELECT 'Facebook · ' || fp.name FROM facebook_pages fp WHERE fp.id = c.source_page_id)
    WHEN 'zalo_oa' THEN 'Zalo OA' END, so.label)";

pub mod export;
pub mod filter;
pub mod list;
pub mod notes;
mod nullable;
pub mod read;
pub mod recent;
pub mod routes;
pub mod snapshot;
pub mod third_party;
pub mod transfer;
pub mod write;

use trinity_db::pg_error::app_error;
use trinity_kernel::error::{AppError, HttpError};

/// Người gọi, đủ cho các kiểm quyền theo dữ liệu. Do guard xác thực (K11) điền vào.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Actor {
    pub user_id: i32,
    pub is_admin: bool,
    /// Email, dùng làm tên người giao thương vụ trong thông báo (`Admin #<id>` khi không có).
    pub email: Option<String>,
    /// `true` khi gọi từ đường AI/MCP: che mọi SĐT bằng `trinity_rbac::mask_phone`. Route HTTP đặt `false`.
    pub mask_phones: bool,
}

/// Che SĐT khi `mask` (đường AI/MCP), ngược lại giữ nguyên.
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

/// Cửa sổ Hoàn tác phía máy chủ (`RESTORE_WINDOW_MS`).
pub const RESTORE_WINDOW_MINUTES: i32 = 10;

/// Số chữ số tối thiểu khi tra SĐT mà SĐT bị che (`Actor::mask_phones`) (chống dò từng chữ số).
pub const MIN_MASKED_PHONE_SEARCH_DIGITS: usize = 9;

/// Câu thông báo của một lỗi (dùng cho `failed[].error` của chuyển hàng loạt, như `err.message` của Nest).
pub(crate) fn error_message(e: &AppError) -> String {
    match e {
        AppError::Http(h) => match h.body().message {
            trinity_kernel::error::Message::One(m) => m,
            trinity_kernel::error::Message::Many(m) => m.join(", "),
        },
        other => other.to_string(),
    }
}
