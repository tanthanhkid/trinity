//! DTO của API admin nền tảng. Mỗi DTO có `parse` + `validate()`: khoá lạ ⇒ 400, kiểu sai hoặc `null` ở trường bắt buộc ⇒ 400.

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use trinity_db::plans::Plan;
use trinity_kernel::error::HttpError;

use crate::config::looks_like_email;

fn obj(v: &Value) -> Result<&Map<String, Value>, HttpError> {
    v.as_object()
        .ok_or_else(|| HttpError::bad_request("Thân yêu cầu phải là một đối tượng JSON"))
}

fn only_keys(m: &Map<String, Value>, allowed: &[&str]) -> Result<(), HttpError> {
    for k in m.keys() {
        if !allowed.contains(&k.as_str()) {
            return Err(HttpError::bad_request(format!("property {k} should not exist")));
        }
    }
    Ok(())
}

fn req_str<'a>(m: &'a Map<String, Value>, key: &str) -> Result<&'a str, HttpError> {
    match m.get(key) {
        Some(Value::String(s)) => Ok(s),
        Some(Value::Null) | None => Err(HttpError::bad_request(format!("{key} không được để trống"))),
        Some(_) => Err(HttpError::bad_request(format!("{key} phải là chuỗi"))),
    }
}

fn email_of(m: &Map<String, Value>) -> Result<String, HttpError> {
    let e = req_str(m, "email")?.trim().to_lowercase();
    if !looks_like_email(&e) {
        return Err(HttpError::bad_request("email không hợp lệ"));
    }
    Ok(e)
}

/// `POST /otp/request`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OtpRequest {
    pub email: String,
}

impl OtpRequest {
    pub fn parse(v: &Value) -> Result<Self, HttpError> {
        let m = obj(v)?;
        only_keys(m, &["email"])?;
        let s = Self { email: email_of(m)? };
        s.validate()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), HttpError> {
        if looks_like_email(&self.email) {
            Ok(())
        } else {
            Err(HttpError::bad_request("email không hợp lệ"))
        }
    }
}

/// `POST /otp/verify`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OtpVerify {
    pub email: String,
    pub code: String,
}

impl OtpVerify {
    pub fn parse(v: &Value) -> Result<Self, HttpError> {
        let m = obj(v)?;
        only_keys(m, &["email", "code"])?;
        let s = Self {
            email: email_of(m)?,
            code: req_str(m, "code")?.trim().to_owned(),
        };
        s.validate()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), HttpError> {
        if self.code.len() == 8 && self.code.bytes().all(|b| b.is_ascii_digit()) {
            Ok(())
        } else {
            Err(HttpError::bad_request("Mã gồm đúng 8 chữ số"))
        }
    }
}

/// `POST /password/login`.
#[derive(Clone, PartialEq, Eq)]
pub struct PasswordLogin {
    pub email: String,
    pub password: String,
}

// Không derive Debug để mật khẩu không lọt vào log.
impl std::fmt::Debug for PasswordLogin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PasswordLogin")
            .field("email", &self.email)
            .finish_non_exhaustive()
    }
}

impl PasswordLogin {
    pub fn parse(v: &Value) -> Result<Self, HttpError> {
        let m = obj(v)?;
        only_keys(m, &["email", "password"])?;
        let s = Self {
            email: email_of(m)?,
            password: req_str(m, "password")?.to_owned(),
        };
        s.validate()?;
        Ok(s)
    }

    /// Không cắt khoảng trắng của mật khẩu. 72 byte là giới hạn của bcrypt.
    pub fn validate(&self) -> Result<(), HttpError> {
        if self.password.is_empty() || self.password.len() > 72 {
            Err(HttpError::bad_request("Mật khẩu không hợp lệ"))
        } else {
            Ok(())
        }
    }
}

/// `PATCH /users/plan`: đổi gói, bật/tắt và/hoặc đặt/xoá hạn gói.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanChange {
    pub email: String,
    pub plan: Option<Plan>,
    pub enabled: Option<bool>,
    /// `None` = không đụng hạn; `Some(None)` = xoá hạn (không hạn); `Some(Some(t))` = đặt hạn.
    pub expires_at: Option<Option<DateTime<Utc>>>,
}

impl PlanChange {
    pub fn parse(v: &Value) -> Result<Self, HttpError> {
        let m = obj(v)?;
        only_keys(m, &["email", "plan", "enabled", "expires_at"])?;
        let plan = match m.get("plan") {
            None => None,
            Some(Value::String(p)) => {
                Some(Plan::parse(p).ok_or_else(|| HttpError::bad_request("plan phải là free, pro hoặc enterprise"))?)
            }
            Some(Value::Null) => return Err(HttpError::bad_request("plan không được null")),
            Some(_) => return Err(HttpError::bad_request("plan phải là chuỗi")),
        };
        let enabled = match m.get("enabled") {
            None => None,
            Some(Value::Bool(b)) => Some(*b),
            Some(Value::Null) => return Err(HttpError::bad_request("enabled không được null")),
            Some(_) => return Err(HttpError::bad_request("enabled phải là true hoặc false")),
        };
        let expires_at = match m.get("expires_at") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(t)) => Some(Some(
                DateTime::parse_from_rfc3339(t)
                    .map_err(|_| {
                        HttpError::bad_request(
                            "expires_at phải là thời điểm RFC 3339 (vd 2026-12-31T23:59:59+07:00) hoặc null",
                        )
                    })?
                    .with_timezone(&Utc),
            )),
            Some(_) => return Err(HttpError::bad_request("expires_at phải là chuỗi thời điểm hoặc null")),
        };
        let s = Self {
            email: email_of(m)?,
            plan,
            enabled,
            expires_at,
        };
        s.validate()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), HttpError> {
        if !looks_like_email(&self.email) {
            return Err(HttpError::bad_request("email không hợp lệ"));
        }
        if self.plan.is_none() && self.enabled.is_none() && self.expires_at.is_none() {
            return Err(HttpError::bad_request("Cần plan, enabled hoặc expires_at"));
        }
        Ok(())
    }
}

/// Giá trị ghi đè gói công ty hợp lệ của `PATCH /orgs/plan` (`mac_dinh` = theo gói chủ, kể cả công ty 1).
pub const ORG_PLAN_VALUES: [&str; 5] = ["free", "pro", "enterprise", "custom", "mac_dinh"];

/// `PATCH /orgs/plan`: đặt (`plan` là chuỗi) hoặc xoá (`plan` là `null`) ghi đè gói của một công ty.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrgPlanChange {
    pub org_id: i64,
    /// `None` = xoá ghi đè.
    pub plan: Option<&'static str>,
}

impl OrgPlanChange {
    pub fn parse(v: &Value) -> Result<Self, HttpError> {
        let m = obj(v)?;
        only_keys(m, &["org_id", "plan"])?;
        let org_id = m
            .get("org_id")
            .and_then(Value::as_i64)
            .filter(|n| *n >= 1)
            .ok_or_else(|| HttpError::bad_request("org_id phải là số nguyên dương"))?;
        let plan = match m.get("plan") {
            None => return Err(HttpError::bad_request("Cần plan (chuỗi, hoặc null để xoá ghi đè)")),
            Some(Value::Null) => None,
            Some(Value::String(p)) => Some(
                ORG_PLAN_VALUES
                    .iter()
                    .find(|k| **k == p.as_str())
                    .copied()
                    .ok_or_else(|| {
                        HttpError::bad_request("plan phải là free, pro, enterprise, custom hoặc mac_dinh")
                    })?,
            ),
            Some(_) => return Err(HttpError::bad_request("plan phải là chuỗi hoặc null")),
        };
        Ok(Self { org_id, plan })
    }
}

/// Query của `GET /users`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsersQuery {
    pub q: Option<String>,
    pub page: i64,
    pub per_page: i64,
}

pub const PER_PAGE_DEFAULT: i64 = 25;
pub const PER_PAGE_MAX: i64 = 100;
pub const Q_MAX: usize = 100;

impl UsersQuery {
    pub fn parse(pairs: &[(String, String)]) -> Result<Self, HttpError> {
        let mut q = None;
        let mut page = 1_i64;
        let mut per_page = PER_PAGE_DEFAULT;
        for (k, v) in pairs {
            match k.as_str() {
                "q" => {
                    let t = v.trim();
                    if t.chars().count() > Q_MAX {
                        return Err(HttpError::bad_request(format!("q tối đa {Q_MAX} ký tự")));
                    }
                    q = (!t.is_empty()).then(|| t.to_owned());
                }
                "page" => {
                    page = v
                        .parse()
                        .map_err(|_| HttpError::bad_request("page phải là số nguyên"))?
                }
                "per_page" => {
                    per_page = v
                        .parse()
                        .map_err(|_| HttpError::bad_request("per_page phải là số nguyên"))?;
                }
                other => return Err(HttpError::bad_request(format!("property {other} should not exist"))),
            }
        }
        let s = Self { q, page, per_page };
        s.validate()?;
        Ok(s)
    }

    pub fn validate(&self) -> Result<(), HttpError> {
        if self.page < 1 || self.page > 1_000_000 {
            return Err(HttpError::bad_request("page phải từ 1"));
        }
        if !(1..=PER_PAGE_MAX).contains(&self.per_page) {
            return Err(HttpError::bad_request(format!("per_page phải từ 1 tới {PER_PAGE_MAX}")));
        }
        Ok(())
    }
}

/// Mẫu LIKE an toàn: thoát `\`, `%`, `_` (câu SQL phải có `ESCAPE '\'`), viết thường, bọc `%…%`.
pub fn like_pattern(q: &str) -> String {
    let mut out = String::from("%");
    for c in q.trim().to_lowercase().chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn otp_request_hop_le_va_khong_hop_le() {
        assert_eq!(
            OtpRequest::parse(&json!({"email": " A@B.co "})).unwrap().email,
            "a@b.co"
        );
        assert!(OtpRequest::parse(&json!({})).is_err());
        assert!(OtpRequest::parse(&json!({"email": null})).is_err());
        assert!(OtpRequest::parse(&json!({"email": 5})).is_err());
        assert!(OtpRequest::parse(&json!({"email": "a@b.co", "x": 1})).is_err());
        assert!(OtpRequest::parse(&json!([])).is_err());
    }

    #[test]
    fn otp_verify_ma_dung_6_so() {
        assert!(OtpVerify::parse(&json!({"email": "a@b.co", "code": "12345678"})).is_ok());
        for bad in ["12345", "123456", "123456789", "1234567a", "", " "] {
            assert!(
                OtpVerify::parse(&json!({"email": "a@b.co", "code": bad})).is_err(),
                "{bad}"
            );
        }
        assert!(OtpVerify::parse(&json!({"email": "a@b.co", "code": null})).is_err());
        assert!(OtpVerify::parse(&json!({"email": "a@b.co", "code": 12345678})).is_err());
    }

    #[test]
    fn mat_khau_dto() {
        assert!(
            PasswordLogin::parse(&json!({"email": "A@b.co", "password": " x y "}))
                .unwrap()
                .password
                == " x y "
        );
        for bad in [
            json!({"email": "a@b.co"}),
            json!({"email": "a@b.co", "password": ""}),
            json!({"email": "a@b.co", "password": 1}),
            json!({"email": "a@b.co", "password": "x".repeat(73)}),
            json!({"email": "a@b.co", "password": "x", "code": "1"}),
        ] {
            assert!(PasswordLogin::parse(&bad).is_err());
        }
        let dbg = format!(
            "{:?}",
            PasswordLogin::parse(&json!({"email": "a@b.co", "password": "bi-mat"})).unwrap()
        );
        assert!(!dbg.contains("bi-mat"));
    }

    #[test]
    fn doi_goi_null_la_400() {
        assert!(PlanChange::parse(&json!({"email": "a@b.co", "plan": null})).is_err());
        assert!(PlanChange::parse(&json!({"email": "a@b.co", "enabled": null})).is_err());
        assert!(PlanChange::parse(&json!({"email": "a@b.co", "plan": "vip"})).is_err());
        assert!(PlanChange::parse(&json!({"email": "a@b.co", "plan": 1})).is_err());
        assert!(PlanChange::parse(&json!({"email": "a@b.co", "enabled": "true"})).is_err());
        assert!(
            PlanChange::parse(&json!({"email": "a@b.co"})).is_err(),
            "cần plan hoặc enabled"
        );
        let ok = PlanChange::parse(&json!({"email": "A@b.co", "plan": "pro", "enabled": false})).unwrap();
        assert_eq!(ok.plan, Some(Plan::Pro));
        assert_eq!(ok.enabled, Some(false));
        assert_eq!(ok.email, "a@b.co");
    }

    #[test]
    fn query_phan_trang() {
        let p = |v: &[(&str, &str)]| {
            UsersQuery::parse(
                &v.iter()
                    .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
                    .collect::<Vec<_>>(),
            )
        };
        let d = p(&[]).unwrap();
        assert_eq!((d.page, d.per_page, d.q), (1, PER_PAGE_DEFAULT, None));
        assert!(p(&[("page", "0")]).is_err());
        assert!(p(&[("per_page", "101")]).is_err());
        assert!(p(&[("per_page", "x")]).is_err());
        assert!(p(&[("khac", "1")]).is_err());
        assert_eq!(p(&[("q", "  ab ")]).unwrap().q.as_deref(), Some("ab"));
        assert_eq!(p(&[("q", "  ")]).unwrap().q, None);
    }

    #[test]
    fn like_thoat_ky_tu_dac_biet() {
        assert_eq!(like_pattern("a%b_c\\d"), "%a\\%b\\_c\\\\d%");
        assert_eq!(like_pattern(" ABC "), "%abc%");
    }
}
