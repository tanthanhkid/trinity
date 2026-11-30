//! JWT HS256 như `@nestjs/jwt`: ký và kiểm bằng cùng `JWT_SECRET`, payload `{ sub, email, sid?, org_id?, type?, iat, exp }` (token cũ mang `cid`).
//! **`leeway = 0`**: mặc định của crate là 60 giây (token hết hạn vẫn dùng thêm một phút), của bản Node là 0.

use std::sync::Once;

use hmac::{Hmac, KeyInit, Mac};
use jsonwebtoken::crypto::{CryptoProvider, JwtSigner, JwtVerifier, KeyUtils};
use jsonwebtoken::errors::{Error, ErrorKind, new_error};
use jsonwebtoken::signature::{self, Signer, Verifier};
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

// Chỉ cần HS256. Tính năng `rust_crypto` của jsonwebtoken kéo cả `rsa` (RUSTSEC-2023-0071, `cargo deny` chặn) và
// `aws_lc_rs` cần cmake, nên cài provider riêng chỉ có HMAC-SHA256 từ `hmac`/`sha2` mà workspace đã dùng. Thuật toán
// khác (HS384, RS256, `none`…) bị từ chối ở bước kiểm `alg`, và nếu lọt tới đây thì provider trả lỗi.
type HmacSha256 = Hmac<Sha256>;

struct Hs256Signer(HmacSha256);
struct Hs256Verifier(HmacSha256);

impl Signer<Vec<u8>> for Hs256Signer {
    fn try_sign(&self, msg: &[u8]) -> Result<Vec<u8>, signature::Error> {
        let mut m = self.0.clone();
        m.update(msg);
        Ok(m.finalize().into_bytes().to_vec())
    }
}

impl JwtSigner for Hs256Signer {
    fn algorithm(&self) -> Algorithm {
        Algorithm::HS256
    }
}

impl Verifier<Vec<u8>> for Hs256Verifier {
    fn verify(&self, msg: &[u8], sig: &Vec<u8>) -> Result<(), signature::Error> {
        let mut m = self.0.clone();
        m.update(msg);
        // Hằng thời gian.
        m.verify_slice(sig).map_err(signature::Error::from_source)
    }
}

impl JwtVerifier for Hs256Verifier {
    fn algorithm(&self) -> Algorithm {
        Algorithm::HS256
    }
}

fn signer_factory(alg: &Algorithm, key: &EncodingKey) -> Result<Box<dyn JwtSigner>, Error> {
    if *alg != Algorithm::HS256 {
        return Err(new_error(ErrorKind::UnsupportedAlgorithm));
    }
    let m = HmacSha256::new_from_slice(key.as_bytes()).map_err(|_| new_error(ErrorKind::InvalidKeyFormat))?;
    Ok(Box::new(Hs256Signer(m)))
}

fn verifier_factory(alg: &Algorithm, key: &DecodingKey) -> Result<Box<dyn JwtVerifier>, Error> {
    if *alg != Algorithm::HS256 {
        return Err(new_error(ErrorKind::UnsupportedAlgorithm));
    }
    let m = HmacSha256::new_from_slice(key.try_get_as_bytes()?).map_err(|_| new_error(ErrorKind::InvalidKeyFormat))?;
    Ok(Box::new(Hs256Verifier(m)))
}

// Provider được cài MỘT lần cho cả tiến trình (`Once`); `Validation::new(HS256)` chỉ nhận header `alg` = HS256 nên
// `signer_factory`/`verifier_factory` với thuật toán khác chỉ là lớp phòng thủ thứ hai.
static PROVIDER: CryptoProvider = CryptoProvider {
    signer_factory,
    verifier_factory,
    key_utils: KeyUtils::new_unimplemented(),
};

fn install_provider() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // Đã có provider khác (tiến trình tự cài) thì giữ nguyên.
        let _ = PROVIDER.install_default();
    });
}

/// Access token 15 phút.
pub const ACCESS_TTL_SECS: u64 = 15 * 60;
/// Refresh token 7 ngày.
pub const REFRESH_TTL_SECS: u64 = 7 * 24 * 3600;

/// Refresh token «chưa có công ty» 24 giờ.
pub const NO_ORG_REFRESH_TTL_SECS: u64 = 24 * 3600;
/// `type` của access token «chưa có công ty».
pub const KIND_NO_ORG: &str = "no_org";
/// `type` của refresh token «chưa có công ty».
pub const KIND_NO_ORG_REFRESH: &str = "no_org_refresh";

/// Payload. Thứ tự trường là thứ tự Node ghi (để token Rust ký giống từng byte token Node với cùng đầu vào).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Claims {
    pub sub: i64,
    /// Access token có email; refresh token của Node không có trường này (không ghi khi rỗng).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub email: String,
    /// `refresh` cho refresh token: KHÔNG được dùng làm access token.
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Chỉ có khi tính năng một-phiên bật lúc đăng nhập; thiếu ⇒ fail-open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sid: Option<String>,
    /// Tổ chức của phiên (`orgs.id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub org_id: Option<i64>,
    /// Tên cũ của `org_id` (token phát trước bảng chung): chỉ đọc; thiếu cả hai = tổ chức 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cid: Option<i64>,
    /// Id PHIÊN đăng nhập (chỉ refresh token): giữ nguyên qua mọi lần làm mới; đăng xuất thu hồi theo id này.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jti: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "ser_time")]
    pub iat: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "ser_time")]
    pub exp: Option<f64>,
    /// Token phát bởi bản khác có thể mang `nbf`; Node kiểm nếu có.
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "ser_time")]
    pub nbf: Option<f64>,
}

/// Số nguyên ghi không có `.0` (như JSON.stringify), số thực giữ nguyên: `exp`/`iat`/`nbf` của Node có thể là số thực.
fn ser_time<S: serde::Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match v {
        #[allow(clippy::cast_possible_truncation)]
        Some(t) if t.fract() == 0.0 && t.abs() < 9.0e15 => s.serialize_i64(*t as i64),
        Some(t) => s.serialize_f64(*t),
        None => s.serialize_none(),
    }
}

impl Claims {
    pub fn access(sub: i64, email: &str, sid: Option<String>, org_id: Option<i64>, now: u64) -> Self {
        Self {
            sub,
            email: email.to_owned(),
            kind: None,
            sid,
            org_id,
            cid: None,
            jti: None,
            iat: Some(now as f64),
            exp: Some((now + ACCESS_TTL_SECS) as f64),
            nbf: None,
        }
    }

    /// Refresh token: `{ sub, type: 'refresh', sid?, org_id?, jti? }`, hạn 7 ngày.
    pub fn refresh(sub: i64, sid: Option<String>, org_id: Option<i64>, jti: Option<String>, now: u64) -> Self {
        Self {
            sub,
            email: String::new(),
            kind: Some("refresh".to_owned()),
            sid,
            org_id,
            cid: None,
            jti,
            iat: Some(now as f64),
            exp: Some((now + REFRESH_TTL_SECS) as f64),
            nbf: None,
        }
    }

    /// Tổ chức của token: `org_id`, token cũ thì `cid`, không có gì = tổ chức 1.
    pub fn company_id(&self) -> i64 {
        self.org_id.or(self.cid).unwrap_or(1)
    }

    pub fn is_refresh(&self) -> bool {
        self.kind.as_deref() == Some("refresh")
    }

    /// Access token thường (không `type`): chỉ loại này được vào API công ty. Token «chưa có công ty» mang `type` riêng nên
    /// KHÔNG qua được kiểm này, dù `org_id` trống (thiếu `org_id` thường được hiểu là công ty 1).
    pub fn is_plain_access(&self) -> bool {
        self.kind.is_none()
    }

    /// Access token của tài khoản chưa có công ty nào: chỉ dùng cho nhóm route `/auth/no-org/*` và nhận lời mời.
    pub fn no_org_access(sub: i64, email: &str, now: u64) -> Self {
        Self {
            kind: Some(KIND_NO_ORG.to_owned()),
            ..Self::access(sub, email, None, None, now)
        }
    }

    /// Refresh token của trạng thái chưa có công ty: hạn 24 giờ TUYỆT ĐỐI tính từ lần đăng nhập (làm mới giữ nguyên `exp` cũ
    /// qua `until`, không gia hạn vô hạn). Đăng xuất thu hồi bằng `tokens_valid_after` (xem `no_org_logout`).
    pub fn no_org_refresh(sub: i64, now: u64, until: Option<f64>) -> Self {
        Self {
            sub,
            email: String::new(),
            kind: Some(KIND_NO_ORG_REFRESH.to_owned()),
            sid: None,
            org_id: None,
            cid: None,
            jti: None,
            iat: Some(now as f64),
            exp: Some(until.unwrap_or((now + NO_ORG_REFRESH_TTL_SECS) as f64)),
            nbf: None,
        }
    }

    pub fn is_no_org_access(&self) -> bool {
        self.kind.as_deref() == Some(KIND_NO_ORG)
    }

    pub fn is_no_org_refresh(&self) -> bool {
        self.kind.as_deref() == Some(KIND_NO_ORG_REFRESH)
    }
}

/// Ký HS256. Lỗi chỉ khi serialize hỏng (không xảy ra với `Claims`).
pub fn sign(claims: &Claims, secret: &str) -> Result<String, Error> {
    install_provider();
    encode(
        &Header::new(Algorithm::HS256),
        claims,
        &EncodingKey::from_secret(secret.as_bytes())?,
    )
}

fn validation() -> Validation {
    let mut v = Validation::new(Algorithm::HS256);
    v.leeway = 0;
    // `exp`/`nbf` kiểm tay ở `verify_at` (đồng hồ truyền vào được, và `exp == now` bị từ chối như Node).
    v.validate_exp = false;
    v.validate_nbf = false;
    // Như `jsonwebtoken` của Node: không bắt buộc có `exp`, không kiểm `aud`.
    v.required_spec_claims.clear();
    v.validate_aud = false;
    v
}

/// Kiểm chữ ký HS256 (chỉ nhận `alg` = HS256) và hạn tại thời điểm `now` (giây Unix), `leeway = 0`: Node từ chối khi
/// `now >= exp` (token hết hạn đúng giây `exp` là hết) và khi `now < nbf`. Mọi lỗi gộp một loại: guard trả cùng một câu 401.
pub fn verify_at(token: &str, secret: &str, now: u64) -> Result<Claims, Error> {
    install_provider();
    let claims =
        decode::<Claims>(token, &DecodingKey::from_secret(secret.as_bytes())?, &validation()).map(|d| d.claims)?;
    let now = now as f64;
    if claims.exp.is_some_and(|e| now >= e) {
        return Err(new_error(ErrorKind::ExpiredSignature));
    }
    if claims.nbf.is_some_and(|n| now < n) {
        return Err(new_error(ErrorKind::ImmatureSignature));
    }
    Ok(claims)
}

/// [`verify_at`] với đồng hồ hệ thống.
pub fn verify(token: &str, secret: &str) -> Result<Claims, Error> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    verify_at(token, secret, now)
}

#[cfg(test)]
mod tests;
