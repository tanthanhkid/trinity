//! Cấu hình admin nền tảng từ biến môi trường.

use std::collections::BTreeMap;

/// Tên biến: danh sách email admin nền tảng, phân cách dấu phẩy.
pub const ENV_ADMIN_EMAILS: &str = "PLATFORM_ADMIN_EMAILS";

/// Tên biến: danh sách `email:bcrypt_hash` (phân cách dấu phẩy, tách ở dấu `:` ĐẦU TIÊN) cho đăng nhập bằng mật khẩu.
/// Trống = tắt hẳn cách này. Email phải nằm trong [`ENV_ADMIN_EMAILS`].
pub const ENV_PASSWORD_HASHES: &str = "PLATFORM_ADMIN_PASSWORD_HASHES";

#[derive(Debug, Clone, Default)]
pub struct Config {
    /// Email admin (viết thường, không trùng).
    pub emails: Vec<String>,
    /// Cookie phiên có cờ `Secure` (khi `APP_PUBLIC_URL` là https).
    pub cookie_secure: bool,
    /// Băm bcrypt mật khẩu theo email (đã viết thường). Rỗng ⇒ không có đăng nhập bằng mật khẩu.
    pub password_hashes: BTreeMap<String, String>,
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
        let password_hashes = parse_password_hashes(&get(ENV_PASSWORD_HASHES).unwrap_or_default(), &emails)?;
        Ok(Self {
            emails,
            cookie_secure,
            password_hashes,
        })
    }

    /// Có bật đăng nhập bằng mật khẩu không (có ít nhất một email kèm băm).
    pub fn password_enabled(&self) -> bool {
        !self.password_hashes.is_empty()
    }

    pub fn is_admin(&self, email: &str) -> bool {
        let e = email.trim().to_lowercase();
        self.emails.contains(&e)
    }
}

/// Tách `email:hash,email:hash`. Lỗi không in băm (chỉ nêu email/thứ tự) để không lộ giá trị ra log.
fn parse_password_hashes(raw: &str, admins: &[String]) -> Result<BTreeMap<String, String>, String> {
    let mut out = BTreeMap::new();
    for (i, entry) in raw.split(',').enumerate() {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let Some((email, hash)) = entry.split_once(':') else {
            return Err(format!(
                "{ENV_PASSWORD_HASHES}: phần tử thứ {} thiếu dấu \":\" (email:bcrypt_hash)",
                i + 1
            ));
        };
        let email = email.trim().to_lowercase();
        let hash = hash.trim();
        if !looks_like_email(&email) {
            return Err(format!("{ENV_PASSWORD_HASHES}: \"{email}\" không phải email hợp lệ"));
        }
        if !admins.contains(&email) {
            return Err(format!(
                "{ENV_PASSWORD_HASHES}: \"{email}\" không nằm trong {ENV_ADMIN_EMAILS}"
            ));
        }
        if !(hash.starts_with("$2") && hash.len() == 60) {
            return Err(format!(
                "{ENV_PASSWORD_HASHES}: băm của \"{email}\" không phải bcrypt (60 ký tự, bắt đầu bằng $2)"
            ));
        }
        if out.insert(email.clone(), hash.to_owned()).is_some() {
            return Err(format!("{ENV_PASSWORD_HASHES}: \"{email}\" xuất hiện hai lần"));
        }
    }
    Ok(out)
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

    // Băm bcrypt giả đúng định dạng (60 ký tự), không phải mật khẩu thật nào.
    fn h1() -> String {
        format!("$2b$10${}", "a".repeat(53))
    }
    fn h2() -> String {
        format!("$2b$10${}", "Z".repeat(53))
    }

    fn cfg2(emails: &str, hashes: Option<&str>) -> Result<Config, String> {
        Config::from_lookup(|k| match k {
            ENV_ADMIN_EMAILS => Some(emails.to_owned()),
            ENV_PASSWORD_HASHES => hashes.map(str::to_owned),
            _ => None,
        })
    }

    #[test]
    fn hash_trong_thi_tat_mat_khau() {
        assert!(!cfg2("a@example.com", None).unwrap().password_enabled());
        assert!(!cfg2("a@example.com", Some("  , ")).unwrap().password_enabled());
    }

    #[test]
    fn hash_tach_o_dau_hai_cham_dau_tien() {
        assert_eq!(h1().len(), 60);
        let c = cfg2(
            "a@example.com,b@example.com",
            Some(&format!(" A@Example.com:{} , b@example.com:{}", h1(), h2())),
        )
        .unwrap();
        assert!(c.password_enabled());
        assert_eq!(
            c.password_hashes.get("a@example.com").map(String::as_str),
            Some(h1().as_str())
        );
        assert_eq!(
            c.password_hashes.get("b@example.com").map(String::as_str),
            Some(h2().as_str())
        );
    }

    #[test]
    fn hash_email_ngoai_danh_sach_admin_thi_loi() {
        let e = cfg2("a@example.com", Some(&format!("c@example.com:{}", h1()))).unwrap_err();
        assert!(e.contains("không nằm trong"));
        assert!(!e.contains(&h1()), "lỗi không được lộ băm");
    }

    #[test]
    fn hash_sai_dinh_dang_thi_loi() {
        assert!(cfg2("a@example.com", Some("a@example.com")).is_err());
        assert!(cfg2("a@example.com", Some("a@example.com:khong-phai-bcrypt")).is_err());
        assert!(
            cfg2(
                "a@example.com",
                Some(&format!("a@example.com:{},a@example.com:{}", h1(), h2()))
            )
            .is_err()
        );
    }
}
