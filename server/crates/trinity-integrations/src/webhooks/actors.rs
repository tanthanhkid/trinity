//! "Chủ thể" của endpoint = `created_by`. `None` khi chủ thể không còn đủ điều kiện (bị khoá, bị xoá, hoặc không còn là
//! Admin/Owner của tổ chức) ⇒ endpoint phải ngừng gửi. Vai trò đọc từ DB (`org_members`), KHÔNG từ JWT.

use std::future::Future;
use std::pin::Pin;

use trinity_db::TenantDb;

use super::payload::ActorScopes;

pub type ActorFuture<'a> = Pin<Box<dyn Future<Output = Result<Option<ActorScopes>, String>> + Send + 'a>>;

pub trait ActorProvider: Send + Sync {
    fn scopes_for<'a>(&'a self, tenant: &'a TenantDb, user_id: i32) -> ActorFuture<'a>;
}
