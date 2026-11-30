//! Guard xác thực: cùng thứ tự kiểm và cùng câu 401 với `packages/rbac-nest/src/jwt-auth.guard.ts`:
//! thiếu token → chữ ký/hạn/refresh → công ty còn hoạt động → blacklist → phiên hiện hành → trạng thái tài khoản.
//! Cộng guard `@Internal` (`x-service-secret`).

use std::sync::Arc;

use chrono::{DateTime, Utc};
use subtle::ConstantTimeEq;
use trinity_db::CompanyRef;
use trinity_kernel::error::HttpError;

use crate::jwt;
use crate::role::OrgRole;
use crate::security::Security;

/// 9 câu 401, nguyên văn bản Node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthError {
    MissingToken,
    InvalidToken,
    CompanyInactive,
    Blacklisted,
    SessionReplaced,
    AccountMissing,
    AccountDeleted,
    AccountLocked,
    /// Tài khoản còn nhưng không (còn) là thành viên đang hoạt động của tổ chức trong token: bị xoá khỏi tổ chức hoặc bị
    /// khoá trong tổ chức đó. Có hiệu lực ngay ở request kế tiếp (đọc DB mỗi request, không cache).
    NotMember,
    ServiceSecret,
}

impl AuthError {
    pub const fn message(self) -> &'static str {
        match self {
            Self::MissingToken => "Token không được cung cấp",
            Self::InvalidToken => "Token không hợp lệ hoặc đã hết hạn",
            Self::CompanyInactive => "Công ty của tài khoản này không còn hoạt động",
            Self::Blacklisted => "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại",
            Self::SessionReplaced => "Tài khoản vừa đăng nhập ở nơi khác, phiên này đã bị đăng xuất",
            Self::AccountMissing => "Tài khoản không tồn tại",
            Self::AccountDeleted => "Tài khoản đã bị xoá, vui lòng liên hệ quản trị viên",
            Self::AccountLocked => "Tài khoản đã bị khoá, vui lòng liên hệ quản trị viên",
            Self::NotMember => "Bạn không còn là thành viên của tổ chức này",
            Self::ServiceSecret => "Thiếu hoặc sai x-service-secret",
        }
    }
}

impl From<AuthError> for HttpError {
    fn from(e: AuthError) -> Self {
        HttpError::unauthorized(e.message())
    }
}

/// Người dùng đã xác thực (`req.user` của bản Node).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthUser {
    pub user_id: i32,
    pub email: String,
    pub company_id: i32,
    /// Vai trò trong tổ chức của token (`org_members.role`), đọc cùng lượt kiểm tài khoản.
    pub role: OrgRole,
}

/// Tài khoản đã xác thực bằng token «chưa có công ty» (không có công ty, không có vai trò).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoOrgUser {
    pub user_id: i32,
    pub email: String,
}

/// `Authorization: Bearer <token>` như `extractTokenFromHeader` (tách theo dấu cách, loại phải đúng `Bearer`); token
/// rỗng coi như không có.
pub fn bearer_token(header: Option<&str>) -> Option<&str> {
    let mut it = header?.split(' ');
    let (kind, token) = (it.next()?, it.next()?);
    (kind == "Bearer" && !token.is_empty()).then_some(token)
}

fn safe_equal(a: &str, b: &str) -> bool {
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

pub struct Authenticator {
    security: Arc<Security>,
    jwt_secret: String,
    /// `INTERNAL_SERVICE_SECRET`, `SERVICE_SECRET` (bỏ giá trị rỗng): giá trị nào đang đặt đều được.
    service_secrets: Vec<String>,
}

/// `(org_members.role, org_members.status, org_members.removed_at)` của người dùng trong tổ chức của kết nối.
type AccountRow = (Option<String>, Option<String>, Option<DateTime<Utc>>);

impl Authenticator {
    pub fn new(security: Arc<Security>, jwt_secret: &str, service_secrets: &[&str]) -> Self {
        Self {
            security,
            jwt_secret: jwt_secret.to_owned(),
            service_secrets: service_secrets
                .iter()
                .filter(|s| !s.is_empty())
                .map(|s| (*s).to_owned())
                .collect(),
        }
    }

    pub fn security(&self) -> &Arc<Security> {
        &self.security
    }

    /// `@Internal`: so `x-service-secret` (hằng thời gian).
    pub fn check_service_secret(&self, provided: Option<&str>) -> Result<(), AuthError> {
        match provided {
            Some(p) if !p.is_empty() && self.service_secrets.iter().any(|e| safe_equal(p, e)) => Ok(()),
            _ => Err(AuthError::ServiceSecret),
        }
    }

    /// Xác thực một request từ giá trị header `Authorization`. Lỗi ngoài ý muốn (DB hỏng…) cũng thành `InvalidToken`,
    /// như `catch` của bản Node.
    pub async fn authenticate(&self, authorization: Option<&str>) -> Result<AuthUser, AuthError> {
        let token = bearer_token(authorization).ok_or(AuthError::MissingToken)?;
        let claims = jwt::verify(token, &self.jwt_secret).map_err(|_| AuthError::InvalidToken)?;
        // Chỉ access token thường (không `type`): refresh và token «chưa có công ty» không vào được API công ty.
        if !claims.is_plain_access() {
            return Err(AuthError::InvalidToken);
        }
        let platform = self.security.platform();
        let cid = claims.company_id();
        let company = match platform.active_company(cid).await {
            Ok(Some(c)) => c,
            Ok(None) => return Err(AuthError::CompanyInactive),
            Err(_) => return Err(AuthError::InvalidToken),
        };
        let user = i32::try_from(claims.sub).map_err(|_| AuthError::InvalidToken)?;
        let cid = company.id();
        if self.security.is_blacklisted(cid, user) {
            return Err(AuthError::Blacklisted);
        }
        if !self.security.is_current_session(cid, user, claims.sid.as_deref()) {
            return Err(AuthError::SessionReplaced);
        }
        // Mỗi request thêm một truy vấn: thu hồi tức thì khi người dùng bị khoá/xoá khỏi tổ chức (trạng thái này CHỈ nằm ở
        // `org_members`, migration 0036; RLS của `users` chỉ cho thấy thành viên ⇒ không thấy dòng = `AccountMissing`).
        match self
            .account_status(company, user)
            .await
            .map_err(|_| AuthError::InvalidToken)?
        {
            None => Err(AuthError::AccountMissing),
            Some((role, m_status, removed)) => {
                let role = role.as_deref().and_then(OrgRole::parse);
                match role {
                    Some(role) if removed.is_none() && m_status.as_deref() == Some("active") => Ok(AuthUser {
                        user_id: user,
                        email: claims.email,
                        company_id: cid,
                        role,
                    }),
                    _ => Err(AuthError::NotMember),
                }
            }
        }
    }

    /// Xác thực access token «chưa có công ty» (tài khoản đăng nhập đúng nhưng không còn công ty hoạt động). Token này CHỈ dùng
    /// cho các route tự gọi hàm này; guard thường ([`Self::authenticate`]) luôn từ chối nó. Kiểm: chữ ký/hạn, loại token, tài
    /// khoản còn tồn tại, và token không cấp trước lần đổi mật khẩu gần nhất.
    pub async fn authenticate_no_org(&self, authorization: Option<&str>) -> Result<NoOrgUser, AuthError> {
        let token = bearer_token(authorization).ok_or(AuthError::MissingToken)?;
        let claims = jwt::verify(token, &self.jwt_secret).map_err(|_| AuthError::InvalidToken)?;
        if !claims.is_no_org_access() {
            return Err(AuthError::InvalidToken);
        }
        let user = i32::try_from(claims.sub).map_err(|_| AuthError::InvalidToken)?;
        let mut conn = self
            .security
            .db()
            .platform()
            .acquire()
            .await
            .map_err(|_| AuthError::InvalidToken)?;
        let row: Option<(String, Option<DateTime<Utc>>)> =
            sqlx::query_as("SELECT email, tokens_valid_after FROM users WHERE id = $1")
                .bind(user)
                .fetch_optional(&mut *conn)
                .await
                .map_err(|_| AuthError::InvalidToken)?;
        let Some((email, after)) = row else {
            return Err(AuthError::AccountMissing);
        };
        if after.is_some_and(|a| claims.iat.unwrap_or(0.0).floor() < a.timestamp() as f64) {
            return Err(AuthError::Blacklisted);
        }
        Ok(NoOrgUser { user_id: user, email })
    }

    async fn account_status(&self, company: CompanyRef, user: i32) -> Result<Option<AccountRow>, trinity_db::DbError> {
        let tenant = self.security.db().tenant(company).await?;
        let mut conn = tenant.acquire().await?;
        // `users` chỉ hiện với tổ chức khi người đó là (hoặc từng là) thành viên; `org_members` của kết nối tổ chức chỉ có dòng
        // của tổ chức đó.
        Ok(sqlx::query_as(
            "SELECT m.role, m.status, m.removed_at
             FROM users u LEFT JOIN org_members m ON m.user_id = u.id AND m.org_id = trinity_org_id()
             WHERE u.id = $1",
        )
        .bind(user)
        .fetch_optional(&mut *conn)
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearer_nhu_extract_token_from_header() {
        assert_eq!(bearer_token(Some("Bearer abc")), Some("abc"));
        assert_eq!(bearer_token(Some("Bearer abc def")), Some("abc"));
        assert_eq!(bearer_token(Some("Bearer ")), None);
        assert_eq!(bearer_token(Some("Bearer")), None);
        assert_eq!(bearer_token(Some("bearer abc")), None);
        assert_eq!(bearer_token(Some("Basic abc")), None);
        assert_eq!(bearer_token(None), None);
    }

    #[test]
    fn chin_cau_401_nguyen_van() {
        let all = [
            (AuthError::MissingToken, "Token không được cung cấp"),
            (AuthError::InvalidToken, "Token không hợp lệ hoặc đã hết hạn"),
            (
                AuthError::CompanyInactive,
                "Công ty của tài khoản này không còn hoạt động",
            ),
            (
                AuthError::Blacklisted,
                "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại",
            ),
            (
                AuthError::SessionReplaced,
                "Tài khoản vừa đăng nhập ở nơi khác, phiên này đã bị đăng xuất",
            ),
            (AuthError::AccountMissing, "Tài khoản không tồn tại"),
            (
                AuthError::AccountDeleted,
                "Tài khoản đã bị xoá, vui lòng liên hệ quản trị viên",
            ),
            (
                AuthError::AccountLocked,
                "Tài khoản đã bị khoá, vui lòng liên hệ quản trị viên",
            ),
            (AuthError::NotMember, "Bạn không còn là thành viên của tổ chức này"),
            (AuthError::ServiceSecret, "Thiếu hoặc sai x-service-secret"),
        ];
        for (e, msg) in all {
            let b = HttpError::from(e).body();
            assert_eq!(b.status_code, 401);
            assert_eq!(serde_json::to_value(&b.message).unwrap(), serde_json::json!(msg));
            assert_eq!(b.error, "Unauthorized");
        }
    }

    #[test]
    fn safe_equal_khac_do_dai_la_false() {
        assert!(safe_equal("abc", "abc"));
        assert!(!safe_equal("abc", "abcd"));
        assert!(!safe_equal("abc", "abd"));
    }
}
