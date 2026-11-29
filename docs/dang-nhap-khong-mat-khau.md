# Đăng nhập không mật khẩu: mã qua email và Google

Từ #675, Trinity đăng nhập giống claude.ai:

- Màn `/login` chỉ có ô email, nút **Tiếp tục với email** và nút **Tiếp tục với Google**. Mật khẩu còn là đường phụ
  («Đăng nhập bằng mật khẩu») cho tài khoản cũ.
- Nhập email ⇒ máy chủ gửi một thư có **mã 6 số** và **link đăng nhập một lần** (dùng cái nào cũng được: link cho máy đang
  mở thư, mã cho trường hợp đọc thư trên điện thoại khác máy). Mã/link hết hạn sau 10 phút và chỉ dùng được một lần.
- Google: OpenID Connect, chỉ xin `openid email profile`. Email Google đã xác minh trùng tài khoản sẵn có ⇒ vào đúng tài
  khoản đó (và gắn Google vào tài khoản). Email chưa có tài khoản mà đang có lời mời còn hiệu lực ⇒ tạo tài
  khoản, nhận lời mời, gắn Google rồi vào thẳng tổ chức đó (xem `docs/thanh-vien.md`). Không có lời mời ⇒ không tự tạo: báo
  lỗi, theo luật cũ (đăng ký công ty mới nếu bản cài đặt mở đăng ký, hoặc nhận lời mời).
- Nhận lời mời (`/invite/<token>`): nhập họ tên ⇒ nhận mã ở email được mời ⇒ vào công ty, không bắt đặt mật khẩu.
- **Cài đặt › Hồ sơ cá nhân**: liên kết / gỡ Google, đặt / đổi / bỏ mật khẩu (không cho bỏ đường đăng nhập cuối cùng).

Thiếu cấu hình nào thì màn đăng nhập ẩn luồng đó (`GET /api/v1/auth/methods` báo `email_login_enabled`,
`google_enabled`, `password_login_enabled`). Không cấu hình gì ⇒ vẫn đăng nhập bằng mật khẩu như cũ.

## Biến môi trường

| Biến | Ý nghĩa |
|---|---|
| `SMTP_HOST`, `MAIL_FROM` | Có cả hai ⇒ bật đăng nhập bằng email. `MAIL_FROM` dạng `Trinity <no-reply@ten-mien.vn>` |
| `SMTP_PORT` | Mặc định 587 (465 khi `SMTP_SECURITY=tls`) |
| `SMTP_USER`, `SMTP_PASS` | Tài khoản SMTP |
| `SMTP_SECURITY` | `starttls` (mặc định, bắt buộc nâng cấp TLS), `tls` (SMTPS 465), `none` (chỉ cho SMTP giả trên máy như mailpit) |
| `MAIL_REPLY_TO` | Địa chỉ nhận khi người dùng bấm Trả lời (tuỳ chọn) |
| `SES_CONFIGURATION_SET` | Amazon SES: thêm header `X-SES-CONFIGURATION-SET` để SES ghi sự kiện gửi/nảy/khiếu nại (tuỳ chọn) |
| `APP_PUBLIC_URL` | Địa chỉ web công khai để dựng link trong thư (không có thì dùng `INTEGRATIONS_PUBLIC_BASE_URL`; không có cả hai thì thư chỉ có mã) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Đủ cả ba ⇒ hiện nút Google. Thiếu một ⇒ máy chủ báo lỗi lúc khởi động |
| `PASSWORD_LOGIN_ENABLED` | `false` ⇒ tắt hẳn đăng nhập bằng mật khẩu (chỉ còn email/Google) |
| `TURNSTILE_SECRET_KEY` | Có ⇒ bắt buộc token Cloudflare Turnstile ở các bước gửi thư và đăng nhập mật khẩu (mục [Chống spam bằng Cloudflare Turnstile](#chống-spam-bằng-cloudflare-turnstile)) |
| `TURNSTILE_SITE_KEY` | Khoá công khai của widget, trả cho web qua `GET /auth/methods` (`turnstile_site_key`) để web nạp widget |
| `TURNSTILE_HOSTNAMES` | Danh sách host (cách nhau bằng dấu phẩy) chấp nhận trong `hostname` Cloudflare trả về; mặc định host của `APP_PUBLIC_URL` |

Cấu hình SMTP/Google sai (cổng, địa chỉ, redirect URI không phải https…) thì `trinity serve` từ chối khởi động và nói rõ
biến nào sai, thay vì tắt lặng lẽ.

## Tạo OAuth client Google

1. Vào Google Cloud Console › **APIs & Services › OAuth consent screen**: chọn *External*, điền tên ứng dụng (Trinity hoặc
   tên công ty), email hỗ trợ, tên miền; phạm vi chỉ cần `openid`, `email`, `profile` (không phải nộp xét duyệt). Bấm
   *Publish app* để người ngoài danh sách test đăng nhập được.
2. **Credentials › Create credentials › OAuth client ID**, loại *Web application*.
   - *Authorized JavaScript origins*: `https://<địa chỉ web>`.
   - *Authorized redirect URIs*: `https://<địa chỉ web>/api/v1/auth/google/callback` (chạy trên máy:
     `http://localhost:3000/api/v1/auth/google/callback`).
3. Chép *Client ID* và *Client secret* vào `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; `GOOGLE_REDIRECT_URI` đúng bằng
   redirect URI đã khai ở bước 2. Khởi động lại máy chủ.

Máy chủ kiểm `id_token` bằng khoá công khai của Google (JWKS, có bộ nhớ đệm, tự tải lại khi Google xoay khoá): chữ ký RS256,
`iss`, `aud`/`azp` = client ID, `exp`, `nonce`, `email_verified = true`. Luồng có `state` (buộc vào trình duyệt bằng cookie
HttpOnly `trinity_google_state`) và PKCE S256.

## Cấu hình SMTP (Amazon SES hoặc dịch vụ khác)

Amazon SES:

1. SES › **Verified identities** › thêm *domain* gửi thư (vd `ten-mien.vn`), bật **Easy DKIM** (RSA 2048) và thêm 3 bản ghi
   CNAME SES đưa vào DNS. Tuỳ chọn: *Custom MAIL FROM domain* (vd `mail.ten-mien.vn`) để SPF căn khớp tên miền.
2. Ra khỏi *sandbox* (Account dashboard › Request production access), nếu không chỉ gửi được tới địa chỉ đã xác minh.
3. **SMTP settings** › *Create SMTP credentials* ⇒ `SMTP_USER`, `SMTP_PASS`; `SMTP_HOST` là endpoint của vùng
   (`email-smtp.<vùng>.amazonaws.com`), cổng 587.
4. Tuỳ chọn: tạo *configuration set* (theo dõi nảy/khiếu nại) và đặt tên vào `SES_CONFIGURATION_SET`.

Dịch vụ khác (Postmark, Mailgun, SendGrid, Google Workspace…): dùng thông số SMTP của dịch vụ, cổng 587 + STARTTLS.

### SPF, DKIM, DMARC — để thư không vào thư rác

- **SPF**: một bản ghi TXT trên tên miền gửi (hoặc MAIL FROM domain), vd `v=spf1 include:amazonses.com -all`
  (thêm `include:` của dịch vụ khác nếu có; chỉ một bản ghi SPF cho mỗi tên miền).
- **DKIM**: bật ở dịch vụ gửi (SES Easy DKIM: 3 CNAME), kiểm thư nhận được có `dkim=pass` với `d=<tên miền của bạn>`.
- **DMARC**: TXT tại `_dmarc.<tên miền>`, bắt đầu bằng `v=DMARC1; p=none; rua=mailto:dmarc@<tên miền>`; chạy ổn vài tuần
  thì nâng lên `p=quarantine` rồi `p=reject`.
- Kiểm: gửi một mã tới địa chỉ của [mail-tester.com](https://www.mail-tester.com) (mục tiêu ≥ 9/10) và xem header
  `Authentication-Results` có `spf=pass`, `dkim=pass`, `dmarc=pass`.

Thư Trinity gửi có bản chữ + HTML, `Message-ID`, `Date`, `Reply-To` (nếu đặt), tiêu đề rõ («Mã đăng nhập Trinity:
123456»), link đầy đủ tên miền (không rút gọn), không ảnh ngoài.

## Chống spam bằng Cloudflare Turnstile

Không bắt buộc. Bật khi bản cài đặt công khai trên Internet và bị bot gửi mã hàng loạt (làm phiền hộp thư người khác, tốn
quota SMTP).

**Tạo widget**: Cloudflare dashboard › **Turnstile › Add widget** (không cần tên miền nằm trên Cloudflare): đặt tên, thêm
hostname của web (đúng host của `APP_PUBLIC_URL`, ví dụ `crm.ten-mien.vn`; thêm `localhost` nếu muốn thử trên máy), *Widget
mode* chọn **Invisible** hoặc **Managed** (web dùng `appearance: interaction-only`: bình thường không hiện gì, Cloudflare
nghi ngờ thì hiện ô kiểm ngay trên form). Lấy **Site Key** và **Secret Key** đặt vào:

```sh
TURNSTILE_SITE_KEY=0x4AAAAAAA...      # công khai
TURNSTILE_SECRET_KEY=0x4AAAAAAA...    # bí mật, chỉ máy chủ giữ
```

Khởi động lại `trinity serve`. Không đặt `TURNSTILE_SECRET_KEY` ⇒ máy chủ không kiểm gì (dev, bản tự cài trong mạng nội bộ).
Có secret mà thiếu site key ⇒ máy chủ ghi cảnh báo lúc khởi động (web không lấy được token nên mọi lượt gửi mã bị chặn).

**Endpoint được bảo vệ** (token trong header `CF-Turnstile-Response` hoặc trường `cf_turnstile_token` của body JSON):

| Endpoint | `action` | Cloudflare không trả lời được (mạng, hết 5 giây, 5xx) |
|---|---|---|
| `POST /api/v1/auth/email/start` (gửi mã, gửi lại mã) | `email_start` | Chặn (fail-closed), ghi log `error` |
| `POST /api/v1/auth/invitations/send-code` | `invite_code` | Chặn (fail-closed), ghi log `error` |
| `POST /api/v1/auth/login` (mật khẩu) | `password_login` | Cho qua, ghi log `warn` (đã có giới hạn tốc độ, không gửi thư ra ngoài) |

`GET /api/v1/auth/google/start` không kiểm: đó là điều hướng cả trang sang Google (không gửi thư, Google tự chống lạm dụng),
gắn token vào đó phải chạy JS trước khi điều hướng mà không thêm được gì.

Máy chủ gọi `https://challenges.cloudflare.com/turnstile/v0/siteverify` với `secret`, `response` và `remoteip` (IP khách
lấy theo lớp IP tin cậy như giới hạn tốc độ; IP không tin được thì không gửi), hạn 5 giây, rồi kiểm `success`, `hostname`
(phải nằm trong `TURNSTILE_HOSTNAMES`, mặc định host của `APP_PUBLIC_URL`; lệch thì log `warn` để vận hành thấy cấu hình
sai) và `action` (bắt buộc có và đúng endpoint).

Trước khi gọi Cloudflare, mỗi IP khách tin được chỉ được 100 lượt qua cổng Turnstile mỗi 10 phút (ba endpoint chung một
xô, đếm cả lượt token thiếu/sai); IP không tin được dùng chung một xô 3000 lượt. Vượt ⇒ `429` kèm `retryAfter`, không gọi
`siteverify` — token giả không làm máy chủ gọi Cloudflare vô hạn. Giới hạn riêng của từng endpoint (thư/email, start/IP…)
vẫn áp dụng sau đó. Thiếu token, token sai/hết hạn/đã dùng ⇒ `400` với một
câu chung «Không xác minh được, thử lại». Web lấy token ngay trước khi gọi API và gỡ widget sau mỗi lần gửi (token chỉ dùng
một lần); script `api.js?render=explicit` chỉ nạp khi máy chủ trả site key; tải script lỗi thì form hiện một dòng nhỏ kèm
nút **Thử lại**, không khoá form.

**CSP**: Trinity không đặt `script-src`/`frame-src` (chỉ `frame-ancestors`). Nếu reverse proxy hoặc CDN phía trước có
Content-Security-Policy riêng, thêm `https://challenges.cloudflare.com` vào `script-src` và `frame-src` (widget là một
iframe), nếu không widget không tải được.

**Thử trên máy**: Cloudflare có khoá thử luôn qua — site key `1x00000000000000000000AA`, secret
`1x0000000000000000000000000000000AA` (luôn sai: `2x0000000000000000000000000000000AA`). Khoá thử có thể trả
`hostname` khác host của web (ví dụ `example.com`), nên khi thử bằng khoá này đừng đặt `APP_PUBLIC_URL`, nếu không máy chủ
từ chối vì hostname. Test tự động giả
`siteverify` bằng wiremock (`mod-auth/tests/turnstile.rs`), không gọi Cloudflare thật.

Script vận hành gọi thẳng các endpoint này (không có trình duyệt) không lấy được token: dùng `POST /api/v1/public/auth/login`
của bên thứ ba hoặc khoá API thay vì `/auth/login`. Không có ngoại lệ "IP loopback": lớp IP coi kết quả loopback là KHÔNG tin
được (thường là proxy cùng máy chưa khai `TRUSTED_PROXY`), bỏ qua theo loopback sẽ mở cửa cho mọi request đi qua proxy đó.

Web: `GET /auth/methods` lỗi mạng/5xx thì thử lại tối đa 3 lần; máy chủ vẫn trả 400 «Không xác minh được» khi web chưa có
site key ⇒ web hỏi lại `/auth/methods` rồi gửi lại đúng một lần. Lấy token chờ tối đa 20 giây (dòng «Đang kiểm tra bảo
mật...»); Cloudflare hiện ô kiểm cần bấm thì chờ tới 2 phút.

Không có tool MCP thay đổi gì ở đây; tool chỉ đọc `auth_login_methods` trả thêm `install.turnstile_enabled`.

## Bảo mật

- DB chỉ lưu HMAC-SHA256 của mã/token (khoá suy từ `JWT_SECRET`, không nằm trong DB), so sánh hằng thời gian. Bảng
  `login_challenges` (từng công ty) ghi email, hạn, số lần sai, thời điểm dùng, IP, user-agent.
- Giới hạn: tối đa 3 lượt mã còn sống mỗi email (mã mới KHÔNG làm mã còn hạn mất hiệu lực, chỉ đẩy lượt cũ nhất ra khi quá
  3); mỗi lần nhập sai trừ lượt của mọi mã đang sống, mã nào sai đủ 5 lần thì chỉ mã đó chết; 3 thư mỗi cặp (IP người yêu
  cầu, email) mỗi 15 phút và trần tuyệt đối 10 thư mỗi email mỗi giờ; `start` 10 lần/giờ cho mỗi cặp IP + email và 300
  lần/giờ cho mỗi IP (công ty dùng chung IP văn phòng không bị khoá); nhập mã 30 lần/giờ cho cặp IP + email, 600 lần/giờ
  cho IP. IP không tin được (sau proxy chưa khai): giới hạn theo email + một trần chung cao.
- Mọi lần nhập mã không thành công trả MỘT câu chung (không nói còn mấy lần, không phân biệt sai/hết hạn/không có mã) để
  không dò được email nào có tài khoản; lý do cụ thể chỉ ghi vào nhật ký.
- **Rủi ro còn lại**: người lạ biết email có thể (1) xin thêm mã từ IP của họ để đẩy mã cũ nhất của chủ email ra (chủ email
  luôn xin được mã mới từ IP của mình, mã mới nhất không bị đẩy); (2) nhập sai để đốt các mã đang sống — chủ email chỉ cần
  xin mã mới; (3) làm hộp thư nạn nhân nhận tới 10 thư/giờ. Không lộ mã, không khoá được tài khoản.
- Bản nhiều công ty: danh tính Google nằm trong schema của công ty và công ty được chọn theo email Google, nên chỉ liên kết
  được Google có CÙNG email với tài khoản Trinity. Tài khoản đã liên kết một Google khác thì đăng nhập bằng Google mới (cùng
  email) bị từ chối và ghi nhật ký `identity_conflict`.
- `PASSWORD_LOGIN_ENABLED=false` tắt mọi đường mật khẩu, kể cả `POST /public/auth/login` của bên thứ ba (403).
- `POST /auth/email/start` trả cùng một phản hồi dù email có tài khoản hay không; thư gửi ở tác vụ nền nên thời gian trả lời
  cũng như nhau.
- Link trong thư trỏ về trang web `/auth/email#token=…` (phần sau `#` không tới máy chủ, không vào log/Referer); trang web
  gọi `POST /auth/email/callback`. Token không bị tiêu thụ bằng GET nên trình quét link của hộp thư (Outlook Safe Links…)
  không đốt mất link.
- Sau Google, phiên trao cho web bằng vé một lần 60 giây trong fragment `/auth/complete#ticket=…`. Tham số `next` chỉ nhận
  đường dẫn nội bộ (chống open redirect).
- Nhật ký `audit_logs` (`action = 'login'`) ghi `metadata.method`: `password`, `email_code`, `email_link`, `google`.
- Tài khoản không mật khẩu lưu `password_hash = ''`; đăng nhập mật khẩu với tài khoản đó vẫn tốn một lần băm (thời gian trả
  lời không lộ tài khoản nào chưa đặt mật khẩu).

## Chạy thử trên máy

SMTP giả: `brew install mailpit && mailpit` (giao diện http://localhost:8025), rồi đặt `SMTP_HOST=127.0.0.1`,
`SMTP_PORT=1025`, `SMTP_SECURITY=none`, `MAIL_FROM=Trinity <no-reply@example.com>`, `APP_PUBLIC_URL=http://localhost:3000`.
Test tự động dùng SMTP giả trong tiến trình (`trinity_mail::fake_smtp`) và JWKS/id_token giả (wiremock), không gửi thư thật.

Tool MCP `auth_login_methods` (chỉ đọc): cách đăng nhập của chính người dùng đang kết nối (có mật khẩu chưa, Google đã
liên kết chưa) và cách nào bản cài đặt đang bật. Không có tool đổi cách đăng nhập: liên kết/gỡ Google và đặt/bỏ mật khẩu
người dùng tự làm ở Cài đặt › Hồ sơ.
