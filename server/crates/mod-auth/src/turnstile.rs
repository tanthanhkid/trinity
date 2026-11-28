//! Cloudflare Turnstile chống spam cho các endpoint đăng nhập công khai (#675 phần chống spam).
//!
//! - Bật khi có `TURNSTILE_SECRET_KEY`; `TURNSTILE_SITE_KEY` trả qua `GET /auth/methods` (`turnstile_site_key`) để web
//!   biết nạp widget. Không có secret ⇒ bỏ qua hoàn toàn (dev, bản tự cài).
//! - Token đọc từ header `CF-Turnstile-Response` hoặc trường `cf_turnstile_token` của body JSON.
//! - Máy chủ gọi `siteverify` (secret, response, remoteip = IP khách tin được), hạn 5 giây, kiểm `success`, `hostname`
//!   (host của `APP_PUBLIC_URL` nếu có) và `action`.
//! - Thiếu/sai token ⇒ 400 một câu chung. Cloudflare không trả lời được: chế độ [`OnUnavailable`] của từng endpoint
//!   (gửi thư: đóng; đăng nhập mật khẩu: mở, vì đã có giới hạn tốc độ và không gửi thư ra ngoài).

#![allow(clippy::result_large_err)]

use std::net::IpAddr;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::Value;
use trinity_kernel::error::HttpError;

/// Địa chỉ xác minh token của Cloudflare.
pub const SITEVERIFY_URL: &str = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/// Header web gửi token (tên Cloudflare dùng cho trường form ẩn).
pub const TOKEN_HEADER: &str = "cf-turnstile-response";
/// Trường body JSON chứa token.
pub const TOKEN_FIELD: &str = "cf_turnstile_token";
/// MỘT câu cho mọi lần không qua (thiếu, sai, hết hạn, dùng lại, Cloudflare lỗi khi fail-closed).
pub const FAILED_MESSAGE: &str = "Không xác minh được, thử lại";
/// Cloudflare giới hạn token tối đa 2048 ký tự.
const MAX_TOKEN_LEN: usize = 2048;
const TIMEOUT: Duration = Duration::from_secs(5);

/// `action` web gắn khi render widget; máy chủ so khớp.
pub mod action {
    pub const EMAIL_START: &str = "email_start";
    pub const INVITE_CODE: &str = "invite_code";
    pub const PASSWORD_LOGIN: &str = "password_login";
}

/// Cloudflare lỗi mạng/5xx thì làm gì.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnUnavailable {
    /// Chặn (endpoint gửi thư ra ngoài).
    Reject,
    /// Cho qua, ghi log (đăng nhập mật khẩu đã có giới hạn tốc độ).
    Allow,
}

/// Cấu hình + client HTTP của Turnstile.
#[derive(Clone)]
pub struct Turnstile {
    secret: String,
    pub site_key: Option<String>,
    /// `hostname` Cloudflare trả về phải nằm trong danh sách này (`TURNSTILE_HOSTNAMES`, mặc định host của
    /// `APP_PUBLIC_URL`); rỗng ⇒ không kiểm.
    pub expected_hostnames: Vec<String>,
    /// Đổi được để test (wiremock).
    pub verify_url: String,
    /// Dựng lười ở lần gọi đầu (nhà cung cấp mã hoá của rustls được cài lúc máy chủ khởi động, sau khi đọc env).
    http: Arc<OnceLock<reqwest::Client>>,
}

impl std::fmt::Debug for Turnstile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Turnstile")
            .field("secret", &"[ẩn]")
            .field("site_key", &self.site_key)
            .field("expected_hostnames", &self.expected_hostnames)
            .field("verify_url", &self.verify_url)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Deserialize)]
struct VerifyResponse {
    #[serde(default)]
    success: bool,
    #[serde(default)]
    hostname: Option<String>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default, rename = "error-codes")]
    error_codes: Vec<String>,
}

/// Vì sao không qua.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TurnstileError {
    Missing,
    /// Cloudflare trả `success: false` hoặc hostname/action không khớp (kèm lý do cho log).
    Rejected(String),
    /// Lỗi mạng, hết giờ, 5xx, JSON hỏng.
    Unavailable(String),
}

impl Turnstile {
    /// Dựng trực tiếp (test). Hostname so không phân biệt hoa thường.
    pub fn new(
        secret: impl Into<String>,
        site_key: Option<String>,
        expected_hostnames: Vec<String>,
        verify_url: impl Into<String>,
    ) -> Self {
        Self {
            secret: secret.into(),
            site_key,
            expected_hostnames: expected_hostnames
                .into_iter()
                .map(|h| h.trim().to_ascii_lowercase())
                .filter(|h| !h.is_empty())
                .collect(),
            verify_url: verify_url.into(),
            http: Arc::default(),
        }
    }

    fn http(&self) -> Result<&reqwest::Client, TurnstileError> {
        if let Some(c) = self.http.get() {
            return Ok(c);
        }
        let c = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .connect_timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| TurnstileError::Unavailable(format!("dựng client HTTP: {e}")))?;
        Ok(self.http.get_or_init(|| c))
    }

    /// Đọc env: không có `TURNSTILE_SECRET_KEY` ⇒ `Ok(None)` (tắt).
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Option<Self>, String> {
        let val = |k: &str| get(k).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let Some(secret) = val("TURNSTILE_SECRET_KEY") else {
            if val("TURNSTILE_SITE_KEY").is_some() {
                tracing::warn!("[auth] có TURNSTILE_SITE_KEY nhưng thiếu TURNSTILE_SECRET_KEY: Turnstile tắt");
            }
            return Ok(None);
        };
        let site_key = val("TURNSTILE_SITE_KEY");
        if site_key.is_none() {
            tracing::warn!(
                "[auth] có TURNSTILE_SECRET_KEY nhưng thiếu TURNSTILE_SITE_KEY: web không lấy được token, mọi lượt gửi mã sẽ bị chặn"
            );
        }
        let hostnames = match val("TURNSTILE_HOSTNAMES") {
            Some(list) => list.split(',').map(str::to_owned).collect(),
            None => val("APP_PUBLIC_URL")
                .and_then(|u| url::Url::parse(&u).ok())
                .and_then(|u| u.host_str().map(str::to_owned))
                .into_iter()
                .collect(),
        };
        Ok(Some(Self::new(secret, site_key, hostnames, SITEVERIFY_URL)))
    }

    /// Thân form của `siteverify` (hàm đồng bộ: `Serializer` không `Send`, không được sống qua `await`).
    fn form(&self, token: &str, remote_ip: Option<IpAddr>) -> String {
        let mut form = form_urlencoded::Serializer::new(String::new());
        form.append_pair("secret", &self.secret).append_pair("response", token);
        if let Some(ip) = remote_ip {
            form.append_pair("remoteip", &ip.to_string());
        }
        form.finish()
    }

    /// Gọi `siteverify` và kiểm kết quả.
    pub async fn verify(
        &self,
        token: Option<&str>,
        remote_ip: Option<IpAddr>,
        action: &str,
    ) -> Result<(), TurnstileError> {
        let token = token.map(str::trim).filter(|t| !t.is_empty());
        let Some(token) = token else {
            return Err(TurnstileError::Missing);
        };
        if token.len() > MAX_TOKEN_LEN {
            return Err(TurnstileError::Rejected("token quá dài".to_owned()));
        }
        let form = self.form(token, remote_ip);
        let resp = self
            .http()?
            .post(&self.verify_url)
            .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(form)
            .send()
            .await
            .map_err(|e| TurnstileError::Unavailable(format!("gọi siteverify: {e}")))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(TurnstileError::Unavailable(format!("siteverify trả HTTP {status}")));
        }
        let body: VerifyResponse = resp
            .json()
            .await
            .map_err(|e| TurnstileError::Unavailable(format!("siteverify trả JSON hỏng: {e}")))?;
        if !body.success {
            // `internal-error` là lỗi phía Cloudflare, không phải token sai.
            if body.error_codes.iter().any(|c| c == "internal-error") {
                return Err(TurnstileError::Unavailable("siteverify: internal-error".to_owned()));
            }
            return Err(TurnstileError::Rejected(format!("error-codes {:?}", body.error_codes)));
        }
        if !self.expected_hostnames.is_empty() {
            let got = body.hostname.as_deref().unwrap_or("").to_ascii_lowercase();
            if !self.expected_hostnames.contains(&got) {
                // Thường là cấu hình lệch (web chạy ở host khác APP_PUBLIC_URL / TURNSTILE_HOSTNAMES): báo to để vận hành thấy.
                tracing::warn!(
                    "[auth] Turnstile: hostname {got:?} không nằm trong {:?} (đặt TURNSTILE_HOSTNAMES nếu web có nhiều host)",
                    self.expected_hostnames
                );
                return Err(TurnstileError::Rejected(format!("hostname {got:?} lệch")));
            }
        }
        // Web luôn gắn action; thiếu action ⇒ token không do màn của Trinity tạo.
        match body.action.as_deref() {
            Some(a) if a == action => Ok(()),
            a => Err(TurnstileError::Rejected(format!("action {a:?} khác {action:?}"))),
        }
    }

    /// Như [`Self::verify`] nhưng đổi kết quả thành lỗi HTTP theo chế độ của endpoint (có log).
    pub async fn check(
        &self,
        token: Option<&str>,
        remote_ip: Option<IpAddr>,
        action: &str,
        on_unavailable: OnUnavailable,
    ) -> Result<(), HttpError> {
        match self.verify(token, remote_ip, action).await {
            Ok(()) => Ok(()),
            Err(TurnstileError::Missing) => Err(HttpError::bad_request(FAILED_MESSAGE)),
            Err(TurnstileError::Rejected(why)) => {
                tracing::info!("[auth] Turnstile từ chối ({action}): {why}");
                Err(HttpError::bad_request(FAILED_MESSAGE))
            }
            Err(TurnstileError::Unavailable(why)) => match on_unavailable {
                OnUnavailable::Reject => {
                    tracing::error!("[auth] Turnstile không xác minh được ({action}), chặn: {why}");
                    Err(HttpError::bad_request(FAILED_MESSAGE))
                }
                OnUnavailable::Allow => {
                    tracing::warn!("[auth] Turnstile không xác minh được ({action}), cho qua: {why}");
                    Ok(())
                }
            },
        }
    }
}

/// Token từ header `CF-Turnstile-Response`, không có thì trường `cf_turnstile_token` của body.
pub fn token_from(headers: &HeaderMap, body: &Value) -> Option<String> {
    headers
        .get(TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .or_else(|| body.get(TOKEN_FIELD).and_then(Value::as_str).map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        |k| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| (*v).to_owned())
    }

    #[test]
    fn doc_env() {
        assert!(Turnstile::from_lookup(env(&[])).unwrap().is_none());
        assert!(
            Turnstile::from_lookup(env(&[("TURNSTILE_SITE_KEY", "0x4AAA")]))
                .unwrap()
                .is_none()
        );
        let t = Turnstile::from_lookup(env(&[
            ("TURNSTILE_SECRET_KEY", " 0x4AAA-secret "),
            ("TURNSTILE_SITE_KEY", "0x4AAA-site"),
            ("APP_PUBLIC_URL", "https://CRM.Example.test/"),
        ]))
        .unwrap()
        .unwrap();
        assert_eq!(t.secret, "0x4AAA-secret");
        assert_eq!(t.site_key.as_deref(), Some("0x4AAA-site"));
        assert_eq!(t.expected_hostnames, vec!["crm.example.test".to_owned()]);
        let many = Turnstile::from_lookup(env(&[
            ("TURNSTILE_SECRET_KEY", "s"),
            ("TURNSTILE_HOSTNAMES", "a.example.test, B.example.test,"),
            ("APP_PUBLIC_URL", "https://crm.example.test"),
        ]))
        .unwrap()
        .unwrap();
        assert_eq!(
            many.expected_hostnames,
            vec!["a.example.test".to_owned(), "b.example.test".to_owned()]
        );
        assert_eq!(t.verify_url, SITEVERIFY_URL);
        assert!(!format!("{t:?}").contains("0x4AAA-secret"));
    }

    #[test]
    fn token_tu_header_hoac_body() {
        let mut h = HeaderMap::new();
        let body = serde_json::json!({ "cf_turnstile_token": "tu-body" });
        assert_eq!(token_from(&h, &body).as_deref(), Some("tu-body"));
        h.insert("CF-Turnstile-Response", "tu-header".parse().unwrap());
        assert_eq!(token_from(&h, &body).as_deref(), Some("tu-header"));
        assert_eq!(token_from(&HeaderMap::new(), &serde_json::json!({})), None);
        assert_eq!(
            token_from(&HeaderMap::new(), &serde_json::json!({ "cf_turnstile_token": 1 })),
            None
        );
    }
}
