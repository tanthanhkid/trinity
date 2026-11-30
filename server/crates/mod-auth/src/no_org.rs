//! Trạng thái «chưa có công ty»: tài khoản đăng nhập ĐÚNG nhưng không còn công ty hoạt động nào (đã rời, bị xoá, bị khoá, công
//! ty bị xoá). Luật chuẩn: `docs/chinh-sach-goi.md` §5 — tài khoản không bao giờ bị kẹt ngoài.
//!
//! Phiên của trạng thái này là cặp token RIÊNG (`type` = `no_org` / `no_org_refresh`, không có công ty): guard thường từ chối
//! chúng nên không gọi được bất kỳ API công ty nào. Chỉ các route `/auth/no-org/*` (hồ sơ tối thiểu + gói, tạo công ty, nhận lời
//! mời, đăng xuất) và `POST /invite/:token/accept` nhận chúng. Tạo công ty / nhận lời mời xong ⇒ cấp token công ty bình thường.

#![allow(clippy::result_large_err)]

use serde_json::{Value, json};
use trinity_auth::jwt::{self, Claims};
use trinity_db::plans;
use trinity_kernel::error::HttpError;

use crate::org::MAX_OWNED_ORGS;
use crate::{AuthService, LoginReason, Res, UserRow, internal, unauthorized};
use trinity_db::CompanyRef;

impl AuthService {
    /// Đăng nhập đã xác thực xong mà không còn công ty hoạt động nào ⇒ vào trạng thái «chưa có công ty» (ghi nhật ký thành công).
    pub(crate) async fn login_without_org(
        &self,
        company: CompanyRef,
        user: &UserRow,
        ip: Option<&str>,
        method: &str,
    ) -> Res<Value> {
        self.log_login_via(company, Some(user.id), &user.email, true, ip, LoginReason::Ok, method)
            .await;
        self.no_org_token_response(user, None).await
    }

    /// Cặp token «chưa có công ty» + hồ sơ tối thiểu. `locked_org` = tên công ty đang khoá tài khoản (nếu có) để web nói đúng sự
    /// thật: bị quản trị khoá khác với đã rời.
    pub(crate) async fn no_org_token_response(&self, user: &UserRow, refresh_until: Option<f64>) -> Res<Value> {
        let now = Self::now() / 1000;
        let sign = |c: &Claims| jwt::sign(c, &self.cfg.jwt_secret).map_err(|e| internal("ký token", e));
        let access = sign(&Claims::no_org_access(i64::from(user.id), &user.email, now))?;
        let refresh = sign(&Claims::no_org_refresh(i64::from(user.id), now, refresh_until))?;
        let locked_org = self
            .platform
            .locked_org_name(user.id)
            .await
            .map_err(|e| internal("công ty khoá", e))?;
        Ok(json!({
            "access_token": access,
            "refresh_token": refresh,
            "no_org": true,
            "locked_org": locked_org,
            "user": {
                "id": user.id,
                "email": user.email,
                "full_name": user.full_name,
                "avatar_url": user.avatar_url,
            },
            "company": null,
            "org": null,
            "orgs": [],
        }))
    }

    /// `POST /auth/refresh` với refresh token «chưa có công ty». Đã có công ty hoạt động (vừa được thêm/nhận lời mời ở nơi
    /// khác) ⇒ cấp phiên công ty (`org_switched: true`); còn không ⇒ cặp token «chưa có công ty» mới.
    pub(crate) async fn refresh_no_org(&self, claims: &Claims) -> Res<Value> {
        let expired = || unauthorized("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại");
        let id = i32::try_from(claims.sub).map_err(|_| expired())?;
        let user = self.find_global_by_id(id).await?.ok_or_else(expired)?;
        if let Some(after) = user.tokens_valid_after
            && claims.iat.unwrap_or(0.0).floor() < after.timestamp() as f64
        {
            return Err(expired());
        }
        if let Some(next) = self
            .platform
            .default_org_for_user(id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?
            && let Some(u) = self.find_by_id(next, id).await?
            && u.status == "active"
        {
            let mut v = self.complete_login(next, u, None, "org_fallback").await?;
            if let Some(o) = v.as_object_mut() {
                o.insert("org_switched".into(), Value::Bool(true));
            }
            return Ok(v);
        }
        self.no_org_token_response(&user, claims.exp).await
    }

    /// Làm mới khi người dùng không còn là thành viên đang hoạt động của công ty trong token (tự rời, bị xoá, bị khoá): không đăng
    /// xuất. Còn công ty khác ⇒ vào đó (`org_switched: true`); không còn ⇒ «chưa có công ty». Phiên đã đăng xuất (id phiên bị thu
    /// hồi) hay token cấp trước lần đổi mật khẩu thì vẫn chết như thường. Không xét blacklist theo công ty: rời/xoá thành viên
    /// chính là thứ đặt blacklist, và người này không có quyền gì ở công ty cũ nữa.
    pub(crate) async fn refresh_after_membership_lost(
        &self,
        claims: &Claims,
        company: CompanyRef,
        user: UserRow,
    ) -> Res<Value> {
        let expired = || unauthorized("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại");
        if let Some(after) = user.tokens_valid_after
            && claims.iat.unwrap_or(0.0).floor() < after.timestamp() as f64
        {
            return Err(expired());
        }
        if let Some(jti) = &claims.jti {
            let mut c = self.conn(company).await?;
            let revoked: Option<String> =
                sqlx::query_scalar("SELECT session_id FROM revoked_sessions WHERE session_id = $1")
                    .bind(jti)
                    .fetch_optional(&mut *c)
                    .await
                    .map_err(|e| internal("phiên thu hồi", e))?;
            if revoked.is_some() {
                return Err(expired());
            }
        }
        // Phiên bị thay bởi lần đăng nhập ở nơi khác (một phiên) thì không dùng để rơi sang công ty khác.
        if !self
            .security
            .is_current_session(company.id(), user.id, claims.sid.as_deref())
        {
            return Err(unauthorized(
                "Tài khoản vừa đăng nhập ở nơi khác, phiên này đã bị đăng xuất",
            ));
        }
        let mut v = self.complete_login(company, user, None, "org_fallback").await?;
        if v.get("no_org").is_none()
            && let Some(o) = v.as_object_mut()
        {
            o.insert("org_switched".into(), Value::Bool(true));
        }
        Ok(v)
    }

    /// Giới hạn tốc độ cho các việc ghi của phiên «chưa có công ty» (tạo công ty, nhận lời mời): theo tài khoản.
    pub async fn no_org_throttle(&self, user_id: i32) -> Res<()> {
        let key = format!("no-org-act:{user_id}");
        if let Some(retry) = self.enforce_rate_limit(&key) {
            return Err(crate::AuthFail(Box::new(crate::AuthFailBody {
                error: HttpError::new(429, "Quá nhiều lần thử, vui lòng thử lại sau"),
                retry_after: Some(retry),
            })));
        }
        self.limiter().record_attempt(&key, Self::now());
        Ok(())
    }

    /// `POST /auth/no-org/logout`: không có phiên phía máy chủ để thu hồi, nên làm token cấp trước lúc này mất hiệu lực
    /// (`tokens_valid_after`) — nhưng CHỈ khi người dùng thật sự không còn công ty nào (không đá phiên công ty ở thiết bị khác).
    pub async fn no_org_logout(&self, user_id: i32) -> Res<Value> {
        let has_org = self
            .platform
            .default_org_for_user(user_id)
            .await
            .map_err(|e| internal("tổ chức của tôi", e))?
            .is_some();
        if !has_org {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            sqlx::query("UPDATE users SET tokens_valid_after = now() WHERE id = $1")
                .bind(user_id)
                .execute(&mut *c)
                .await
                .map_err(|e| internal("đăng xuất", e))?;
        }
        Ok(json!({ "message": "Đăng xuất thành công" }))
    }

    /// `GET /auth/no-org/me`: hồ sơ tối thiểu, gói thực tế của tôi, số công ty còn được tạo, lời mời đang chờ.
    pub async fn no_org_overview(&self, user_id: i32) -> Res<Value> {
        let user = self
            .find_global_by_id(user_id)
            .await?
            .ok_or_else(|| unauthorized("Tài khoản không tồn tại"))?;
        let (state, owned) = {
            let mut c = self
                .db
                .platform()
                .acquire()
                .await
                .map_err(|e| internal("platform", e))?;
            let state = plans::plan_of_email(&mut c, &user.email)
                .await
                .map_err(|e| internal("gói của tôi", e))?;
            let owned = plans::count_owned_orgs(&mut c, user_id)
                .await
                .map_err(|e| internal("đếm công ty", e))?;
            (state, owned)
        };
        let plan = state.for_limits();
        let limit = plan.limits().companies;
        // Trần cứng 20 công ty/người áp cả khi gói không giới hạn.
        let cap = limit.map_or(MAX_OWNED_ORGS as i64, |l| l.min(MAX_OWNED_ORGS as i64));
        let remaining = (cap - owned).max(0);
        let locked_org = self
            .platform
            .locked_org_name(user_id)
            .await
            .map_err(|e| internal("công ty khoá", e))?;
        Ok(json!({
            "user": {
                "id": user.id,
                "email": user.email,
                "full_name": user.full_name,
                "avatar_url": user.avatar_url,
            },
            "plan": { "plan": plan.as_str(), "label": plan.label(), "company_limit": limit, "owned_companies": owned },
            "can_create": remaining > 0,
            "companies_left": remaining,
            "locked_org": locked_org,
            "invitations": self.pending_invitations_for(&user.email).await?,
        }))
    }
}
