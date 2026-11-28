//! Máy chủ OAuth 2.1 cho kết nối AI (M37, docs/rust/PLAN.md mục 4.8): chuyển từ `services/crm/src/integrations/oauth/*`.
//!
//! - [`config`]: scope, thời hạn, URL gốc (không bao giờ suy từ header `Host`), cờ bật.
//! - [`metadata`]: RFC 8414 / 9728.
//! - [`clients`]: DCR (RFC 7591), CIMD (tải qua lớp chống SSRF), xác thực client; sổ client chung nằm ở công ty 1.
//! - [`authorize`], [`consent`]: kiểm yêu cầu uỷ quyền, PKCE S256, token consent HMAC.
//! - [`tokens`]: đổi mã, xoay refresh (cửa sổ đồng thời 10 giây, dùng lại ngoài cửa sổ ⇒ thu hồi cả chuỗi), thu hồi,
//!   [`OauthCtx::verify_access_token`] cho MCP (M39).
//! - [`connections`]: danh sách / thu hồi kết nối AI cho màn "Kết nối AI".
//! - [`routes`]: 9 route (bảng [`routes::specs`], nạp vào `trinity-bin` để so với `routes.json`) và router axum.
//!
//! Job dọn định kỳ nằm ở `trinity_integrations::purge::oauth_purge_job` (K35).

pub mod authorize;
pub mod clients;
pub mod config;
pub mod connections;
pub mod consent;
pub mod crypto;
pub mod ctx;
pub mod error;
pub mod metadata;
pub mod redirect;
pub mod routes;
pub mod tokens;
mod util;

pub use config::OauthConfig;
pub use ctx::{Limiters, OauthCtx};
pub use routes::{api_router, specs};
pub use tokens::VerifiedAccessToken;
