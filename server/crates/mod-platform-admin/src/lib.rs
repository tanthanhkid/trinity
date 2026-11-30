//! Trang admin nền tảng (docs/goi-dich-vu.md): chủ hệ thống đăng nhập bằng OTP gửi qua email, xem danh sách người dùng (theo
//! email), đổi gói dịch vụ (`free` / `pro` / `enterprise`) và bật/tắt gói của từng người.
//!
//! - Danh sách email admin lấy từ biến môi trường `PLATFORM_ADMIN_EMAILS` (phân cách dấu phẩy) — [`Config`]. Không có email nào
//!   trong mã nguồn; biến trống thì không ai đăng nhập được.
//! - Đăng nhập: `POST /otp/request` (luôn trả cùng một câu, dù email có thuộc danh sách hay không) rồi `POST /otp/verify`. Mã 8 số,
//!   hạn 10 phút, chỉ lưu băm, sai tối đa 5 lần, gửi tối đa 3 mã mỗi 15 phút cho một email. Đúng mã ⇒ phiên admin riêng: cookie
//!   `HttpOnly` + `SameSite=Strict` chứa token ngẫu nhiên (DB chỉ giữ băm), hạn 8 giờ, tách hẳn phiên người dùng công ty.
//! - Tuỳ chọn: `PLATFORM_ADMIN_PASSWORD_HASHES` (`email:bcrypt_hash`) bật `POST /password/login` (email + mật khẩu, cùng phiên/cookie
//!   như OTP, một câu lỗi chung, trần theo IP và email+IP) và `GET /methods` cho web biết có hiện form mật khẩu không.
//! - Mọi route ở `/api/v1/platform-admin/*` khai `Access::Public` (không dùng token công ty) và tự kiểm phiên admin ở handler;
//!   thiếu phiên ⇒ 401. Không có tool MCP cho phần admin.
//! - Đổi gói ghi nhật ký (ai đổi, lúc nào, từ gì sang gì) vào `platform_admin_audit`.

// `HttpError` là kiểu lỗi chung của các mô-đun HTTP (cùng cách với mod-contacts, mod-public-api).
#![allow(clippy::result_large_err)]

pub mod config;
pub mod dto;
pub mod routes;
pub mod service;

pub use config::Config;
pub use routes::{Ctx, api_router, specs};
pub use service::{Service, Session};
