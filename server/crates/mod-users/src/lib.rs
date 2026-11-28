//! Người dùng và thành viên của tổ chức (mô hình Claude Team, PR C): `/api/v1/users`, ghim menu, `/api/v1/org/members*`,
//! `/api/v1/org/transfer-owner` và API cũ `/api/v1/members*` (cùng dữ liệu, giữ cho web cũ).
//!
//! - [`service`]: logic + DB (hàm nhận [`Ctx`] và [`Actor`]).
//! - [`guards`]: Chủ sở hữu không bị đụng, hạn mức người dùng, lời mời đang chờ.
//! - [`members`]: thành viên, vai trò, rời tổ chức, chuyển quyền chủ, chuyển dữ liệu khi xoá.
//! - [`pinned`]: ghim menu.
//! - [`routes`]: bảng route ([`routes::specs`], nạp vào `trinity-bin` để so với `routes.json`) và router axum.

pub mod guards;
pub mod members;
pub mod pinned;
pub mod routes;
pub mod service;

pub use guards::Actor;
pub use routes::{api_router, specs};
pub use service::Ctx;
