//! Team (M09), chuyển từ `services/crm` (`teams`). Thành viên của team là `users.team_id`; người phụ trách là nhãn
//! (`teams.team_lead_id`, một user đang hoạt động).
//!
//! Mỗi hàm nhận `&mut PgConnection` đã gắn công ty (`TenantConn`/`TenantTx` deref ra kiểu này) và trả `AppError`
//! của K05; tầng route chỉ việc: extractor K15 → kiểm tay → hàm ở đây → JSON. Quyền: `org.manage` cho mọi
//! endpoint ghi và cho `GET /management/teams`, `…/members`; `for-filter`, `lead-filter` chỉ cần đăng nhập
//! (`contracts/routes.json`). 9 endpoint:
//!
//! | Endpoint | Hàm |
//! |---|---|
//! | `GET/POST /management/teams` | [`teams::find_all`], [`teams::create`] |
//! | `PATCH/DELETE /management/teams/:id` | [`teams::update`], [`teams::remove`] |
//! | `GET/POST /management/teams/:id/members` | [`teams::list_members`], [`teams::add_members`] |
//! | `DELETE /management/teams/:id/members/:userId` | [`teams::remove_member`] |
//! | `GET /management/teams/for-filter`, `/lead-filter` | [`teams::list_for_filter`], [`teams::list_team_lead_filter`] |
//!
//! Route HTTP ở [`routes`].

mod nullable;
pub mod routes;
pub mod teams;

use trinity_db::{CompanyRef, Db};
use trinity_kernel::error::AppError;

/// Phụ thuộc của module: dựng một lần ở `serve` rồi chia sẻ.
pub struct Ctx {
    pub db: Db,
}

// AppError của kernel là kiểu lỗi chung; giữ nguyên, không bọc Box.
#[allow(clippy::result_large_err)]
impl Ctx {
    pub async fn conn(&self, company: CompanyRef) -> Result<trinity_db::TenantConn, AppError> {
        self.db
            .tenant(company)
            .await
            .map_err(AppError::internal)?
            .acquire()
            .await
            .map_err(AppError::internal)
    }
}

/// Độ dài như `String.length` của JS (đơn vị UTF-16), cho `@MinLength`/`@MaxLength`/`@Length`.
pub(crate) fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `{ ok: true }` của `remove`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct OkBody {
    pub ok: bool,
}

pub(crate) const OK: OkBody = OkBody { ok: true };

#[allow(clippy::needless_pass_by_value)]
pub(crate) fn db(e: sqlx::Error) -> AppError {
    trinity_db::pg_error::app_error(&e)
}
