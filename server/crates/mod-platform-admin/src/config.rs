//! Cấu hình admin nền tảng từ biến môi trường.

/// Tên biến: danh sách email admin nền tảng, phân cách dấu phẩy.
pub const ENV_ADMIN_EMAILS: &str = "PLATFORM_ADMIN_EMAILS";

#[derive(Debug, Clone, Default)]
pub struct Config {
    /// Email admin (viết thường, không trùng).
    pub emails: Vec<String>,
    /// Cookie phiên có cờ `Secure` (khi `APP_PUBLIC_URL` là https).
    pub cookie_secure: bool,
}

impl Config {
    /// Đọc `PLATFORM_ADMIN_EMAILS` (và `APP_PUBLIC_URL` để biết có đặt `Secure` cho cookie không). Phần tử không phải email ⇒ lỗi
    /// (chặn khởi động thay vì lặng lẽ bỏ).
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let mut emails: Vec<String> = Vec::new();
        for raw in get(ENV_ADMIN_EMAILS).unwrap_or_default().split(',') {
            let e = raw.trim().to_lowercase();
            if e.is_empty() {
                continue;
            }
            if !looks_like_email(&e) {
                return Err(format!("{ENV_ADMIN_EMAILS}: \"{e}\" không phải email hợp lệ"));
            }
            if !emails.contains(&e) {
                emails.push(e);
            }
        }
        let cookie_secure = get("APP_PUBLIC_URL").is_some_and(|u| u.trim().to_lowercase().starts_with("https://"));
        Ok(Self { emails, cookie_secure })
    }

    pub fn is_admin(&self, email: &str) -> bool {
        let e = email.trim().to_lowercase();
        self.emails.contains(&e)
    }
}

/// Kiểm đơn giản: có đúng một `@`, hai phía không rỗng, phía sau có dấu chấm, không khoảng trắng.
pub fn looks_like_email(s: &str) -> bool {
    let Some((local, domain)) = s.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !s.chars().any(char::is_whitespace)
        && s.len() <= 254
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(v: Option<&str>) -> Result<Config, String> {
        Config::from_lookup(|k| (k == ENV_ADMIN_EMAILS).then(|| v.unwrap_or_default().to_owned()))
    }

    #[test]
    fn danh_sach_email_chuan_hoa_va_bo_trung() {
        let c = cfg(Some(" A@Example.com, b@example.com ,,a@example.com")).unwrap();
        assert_eq!(c.emails, vec!["a@example.com", "b@example.com"]);
        assert!(c.is_admin("  B@EXAMPLE.com "));
        assert!(!c.is_admin("c@example.com"));
    }

    #[test]
    fn rong_thi_khong_ai_la_admin() {
        let c = cfg(None).unwrap();
        assert!(c.emails.is_empty());
        assert!(!c.is_admin("a@example.com"));
    }

    #[test]
    fn email_sai_thi_loi() {
        assert!(cfg(Some("khong-phai-email")).is_err());
        assert!(cfg(Some("a@b")).is_err());
    }

    #[test]
    fn cookie_secure_theo_https() {
        let get = |k: &str| match k {
            "APP_PUBLIC_URL" => Some("https://crm.example.test".to_owned()),
            _ => None,
        };
        assert!(Config::from_lookup(get).unwrap().cookie_secure);
        assert!(!Config::from_lookup(|_| None).unwrap().cookie_secure);
    }
}
