# Gói dịch vụ và trang quản trị nền tảng

Luật chuẩn nằm ở [chinh-sach-goi.md](chinh-sach-goi.md); tài liệu này mô tả cách mã thực hiện. Trinity chỉ có **một khái niệm gói
cho khách hàng**: gói của người chủ (`user_plans`, theo email). Mọi hạn mức của một công ty (khách hàng, số người dùng, tính năng
gắn gói, hạn mức kênh) suy ra từ **gói thực tế** của công ty đó: ghi đè theo công ty nếu có, không thì gói của chủ sở hữu. Có một
trang quản trị nền tảng để người vận hành đổi gói, đặt hạn gói và ghi đè gói theo công ty.

## Bật giới hạn: `PLAN_LIMITS_ENABLED`

Giới hạn gói **mặc định TẮT** (bản tự cài mã nguồn mở: ai cũng như Enterprise). Bản SaaS đặt `PLAN_LIMITS_ENABLED=true` rồi khởi
động lại. Giá trị hợp lệ: `true/1/yes/on` (bật), `false/0/no/off` hoặc để trống (tắt); giá trị khác ⇒ `trinity serve` và
`trinity check-config` báo lỗi. Khi tắt, chỉ việc **chặn** dừng: không công ty/khách nào bị từ chối, web ẩn thẻ gói
(`service_plan.limits_enabled = false`), còn bảng `user_plans`, trang `/platform-admin` và đổi gói vẫn chạy bình thường (nên có
thể chuẩn bị gói trước rồi mới bật).

## Gói và hạn mức

Bảng gói duy nhất trong mã: `trinity_db::plans::Plan::limits` (và `FREE_LOCKED_FEATURES`).

| | Free | Pro | Enterprise |
|---|---|---|---|
| Số công ty được làm chủ | 1 | 3 | không giới hạn (xem ghi chú) |
| Khách hàng mỗi công ty | 50 | 5.000 | không giới hạn |
| Người dùng mỗi công ty (kể cả lời mời đang chờ) | 3 | 30 | không giới hạn |
| Tính năng gắn gói (`ai_briefing`, `lead_scoring`, `stale_reminders`, `online_store`) | không có | có | có |
| Kênh Facebook / Zalo OA | có | có | có |
| Tin gửi hàng loạt / ngày | 50 | 1.000 | 5.000 |
| Người nhận tối đa / chiến dịch | 50 | 1.000 | 2.000 |
| Bài đăng / hẹn giờ mỗi ngày | 3 | 40 | 200 |
| Trả lời bình luận tự động / giờ | 20 | 200 | 1.000 |

Ghi chú: mọi người dùng, kể cả Enterprise, vẫn chịu trần cứng 20 công ty làm chủ của API tạo công ty (`MAX_OWNED_ORGS`).

### Gói thực tế của một công ty

`trinity_db::plans::org_plan` (chạy trên kết nối tổ chức) là chỗ DUY NHẤT quyết định; cổng tính năng (`GET/PUT /settings/org-features`),
`GET /settings/usage`, `GET /org`, hạn mức khách, chỗ người dùng, hạn mức kênh (`mod-channel-guard`, cache ≤ 30 giây) và báo cáo kênh
đều gọi nó.

1. **Ghi đè theo công ty** (`settings.org_plan`, chỉ quản trị nền tảng đặt): `free`, `pro`, `enterprise` hoặc `custom` (hợp đồng riêng,
   hạn mức như Enterprise). `mac_dinh`, rỗng hoặc giá trị lạ = **không ghi đè**. Khoá gói bán cũ được quy về bậc gần nhất
   (`ket_noi`, `tro_ly_giam_doc` ⇒ Free; `tro_ly_kinh_doanh` ⇒ Pro; `tro_ly_van_hanh` ⇒ Enterprise). **Công ty 1 không có dòng ⇒
   `custom`** (như trước).
2. Không ghi đè ⇒ gói của chủ sở hữu, theo bảng trạng thái: gói đã đặt khi `enabled = true` và chưa hết hạn; `enabled = false`,
   `plan_expires_at` đã qua hoặc không có dòng ⇒ Free (dữ liệu giữ; gia hạn là trở lại ngay).
3. `PLAN_LIMITS_ENABLED=false` ⇒ mọi công ty tính như Enterprise (người dùng, tính năng không giới hạn; kênh áp mức Enterprise).

Số người dùng tối đa lấy từ MỘT hàm: `trinity_db::plans::org_max_users` (`OrgPlan::max_users`); tạo người, mở khoá, mời, nhận lời mời và
danh sách thành viên đều dùng nó.

### Hạ gói và vượt hạn mức

Hạ gói không bao giờ xoá dữ liệu hay đá người ra; chỉ chặn TẠO THÊM / BẬT THÊM: công ty đang có vẫn dùng bình thường; khách vượt
trần: giữ hết, chặn tạo/khôi phục; người dùng vượt: không ai bị gỡ, chặn mời mới và mở khoá, thẻ gói báo «đang vượt X/Y»; tính năng
gắn gói: tắt (403, cấu hình giữ nguyên, nâng gói là bật lại); hạn mức kênh áp ngay.

Quy tắc:

- Bảng `user_plans(email, plan, enabled, plan_expires_at, ...)`, khoá chính là **email chuẩn hoá**. Không có dòng ⇒ coi là `free`.
  `plan_expires_at` trống = không hạn; quá hạn ⇒ tính Free. Còn ≤ 7 ngày thì thẻ gói ở Cài đặt › Tổ chức cảnh báo. Chưa có thanh toán
  tự động: gia hạn do quản trị nền tảng làm tay (migration `0040_goi_het_han_va_ghi_de`, không đổi gói của ai đang có).
- **Một cách chuẩn hoá email duy nhất: `lower(btrim(email))`**, do chính SQL tính ở mọi chỗ (tra gói, ghi gói, JOIN `users`→`user_plans`,
  chính sách RLS, backfill migration/khởi động, chỉ mục `users_lower_email_idx`, tìm ở trang admin). Rust không tự chuẩn hoá rồi bind
  mà truyền email thô cho SQL (`plans::EMAIL_KEY_SQL`), nên hai phía không thể lệch nhau kể cả ký tự ngoài ASCII hay khoảng trắng thừa.
- **Đổi email tài khoản ⇒ gói đi theo người** (`PATCH /users/:id` có `email`, `plans::move_plan_on_email_change`): `UPDATE users`, so
  gói của người dùng với dòng đặt sẵn cho email mới và **giữ gói CAO hơn** (so gói đang hiệu lực; bằng nhau thì theo người dùng), bỏ
  dòng cũ nếu không còn tài khoản nào dùng, ghi `platform_admin_audit` (`action = "email_change"`, `admin_email = "email-change:user#<id>:
  <cũ> -> <mới>"`), tất cả trong một giao dịch.
- **Mặc định hạn mức của công ty theo gói của chủ sở hữu** (người có vai trò `owner` trong `org_members`), trừ khi công ty có ghi đè.
  Thành viên và quản trị viên không có gói riêng ảnh hưởng tới công ty.
- `enabled = false` hoặc hết hạn ⇒ áp hạn mức của `free` (dữ liệu hiện có không bị xoá; chỉ chặn tạo thêm).
- **Mời lại người đang bị khoá** ⇒ 409 «Người này đang bị khoá trong công ty — hãy mở khoá thay vì mời lại.» (cả lúc mời lẫn lúc nhận
  lời mời cũ); người đã bị xoá vẫn mời lại được.
- Migration `0039_goi_dich_vu` cho mọi người dùng **đã có** lúc chạy migration gói `enterprise` (không ai bị tụt hạn mức). Người
  đăng ký sau đó được ghi dòng `free` ngay khi tạo tài khoản.
- Người **lọt khe chuyển giao** (tạo bởi bản cũ sau lúc migration backfill, trước lúc bản mới thay thế, nên không có dòng gói): mỗi
  lần `trinity serve` khởi động chạy `plans::backfill_legacy_users`, ghi `enterprise` cho người có `created_at` TRƯỚC mốc
  `plan_rollout.started_at` (ghi ở lần khởi động đầu của bản có gói) và chưa có dòng. Lặp lại được, không đè gói quản trị đã đổi;
  người đăng ký SAU mốc mà không có dòng vẫn là Free.
- Số công ty làm chủ chỉ đếm công ty **đang hoạt động** (`orgs.status = 'active'`) mà người đó còn là thành viên hoạt động (cùng bộ
  lọc với danh sách công ty của tôi): xoá công ty thì tạo lại được.
- Khách hàng đã xoá mềm (`deleted_at`) không tính vào hạn mức.
- Việc kiểm là `COUNT` trước khi chèn, không khoá bảng: hai yêu cầu đồng thời có thể vượt trần vài khách. Riêng **tạo công ty** được
  tuần tự hoá bằng khoá tư vấn theo người dùng nên không vượt số công ty của gói.

Mã nằm ở `server/crates/trinity-db/src/plans.rs`: một hàm đếm dùng chung cho mọi module (`contact_limit_hit`, thêm nhiều khách một lúc
thì `contact_limit_hit_adding`), cộng `assert_contact_capacity` (đường người dùng/API ⇒ lỗi 403) và `has_contact_capacity` (đường tự động
⇒ bỏ qua và ghi cảnh báo). Tắt `PLAN_LIMITS_ENABLED` thì các hàm này **trả sớm, không đụng DB**. **Mỗi đường tạo khách kiểm hạn mức đúng
một lần**: đường tự động đã gọi `has_contact_capacity` thì chèn bằng `insert_contact_in_tx` / `insert_in_tx` (không kiểm lại), đường người
dùng dùng `create_contact_in_tx` / `create_in_tx` (có kiểm).

## Chỗ bị chặn

**Tạo công ty** (kiểm trong `provision::create_org`): API `POST /api/v1/orgs` và công cụ AI `create_org`. Trả 403 với
`error: "plan_limit_companies"` và câu «Gói Free chỉ được 1 công ty, nâng gói để tạo thêm.»

**Tạo khách hàng** trả 403 `error: "plan_limit_contacts"`, câu «Gói Free chỉ được tối đa 50 khách hàng mỗi công ty. Hãy nâng gói để thêm khách hàng.»:

| Đường | Nơi kiểm |
|---|---|
| REST `POST /contacts`, nhập tệp, công cụ AI `create_contact` | `mod-contacts::write::create` |
| Lõi tạo khách của bên thứ ba (kiểm lần cuối trong giao dịch) | `mod-contacts::third_party::create_in_tx` |
| API công khai `POST /api/v1/public/contacts` và lõi tạo khách dùng chung | `mod-public-api::service::create_contact_in_tx` |

**Nguồn tự động** không được làm hỏng việc chính: đủ trần thì **không tạo khách**, vẫn lưu tin nhắn/biên nhận, và ghi cảnh báo
(`Không tạo khách từ …`). Nâng gói rồi ghép tay hội thoại với khách.

| Nguồn | Hành vi khi đủ trần |
|---|---|
| Zalo OA (`mod-zalo::contacts`) | Hội thoại vẫn lưu, chưa gắn khách |
| Messenger, bình luận Facebook, link chat Facebook (`mod-facebook`) | Tin/bình luận vẫn lưu, chưa gắn khách |
| Facebook Lead Ads (`mod-facebook::leads`) | Ghi biên nhận `plan_limit` KÈM dữ liệu lead (tên, SĐT, email, câu trả lời form ở `facebook_lead_receipts.payload`), trả OK (Meta không gửi lại), không tạo khách. Đọc lại bằng `GET /api/v1/facebook/lead-receipts` (CHỈ Admin/Owner; thành viên thường 403; mới nhất trước, tối đa 200) để tạo khách bằng tay sau khi nâng gói |
| Webhook nhận khách vào (`trinity-integrations::webhooks::inbound`) | Trả 200 như thường (không rollback, bên gửi không gửi lại), không tạo khách; dữ liệu giữ ở `webhook_inbound_receipts.payload` (biên nhận không có `external_id` thì sinh khoá `plan_limit:<uuid>`); nhật ký kiểm toán ghi `result = plan_limit`. Khách đã có (cùng SĐT) vẫn được ghép |
| Trang bán hàng (`mod-store::shop`) | Đơn hàng vẫn nhận, không tạo khách và không ghi hoạt động khách |

Cũng tính vào hạn mức:

- **Khôi phục khách đã xoá mềm** (`POST /contacts/:id/restore`, `mod-contacts::write::restore`): thêm lại một khách còn hiệu lực nên bị
  chặn 403 `plan_limit_contacts` như tạo mới (kiểm sau kiểm trùng SĐT). Khôi phục nhiều khách một lúc (nếu có) dùng
  `assert_contact_capacity_for(conn, n)`: kiểm theo số lượng, `hiện có + n > trần` mới chặn.
- **Chuyển quyền chủ** (`POST /org/transfer-owner`): người nhận thành chủ của THÊM một công ty nên phải còn chỗ theo số công ty của
  gói người nhận (`org_limit_hit`), không thì 403 `plan_limit_companies`, không đổi gì. Hạn mức khách của công ty theo gói CHỦ SỞ HỮU,
  nên người nhận ở gói THẤP hơn chủ hiện tại (có tính `PLAN_LIMITS_ENABLED`) ⇒ 409 «Người nhận đang ở gói X, công ty sẽ bị giới hạn Y
  khách; hãy nâng gói của người nhận trước khi chuyển quyền chủ». Kiểm tra gói chạy bằng kết nối platform XONG rồi mới mở giao dịch
  tổ chức (không giữ hai kết nối); giao dịch tổ chức lấy khoá advisory theo người nhận (`SIGNUP_LOCK`, cùng khoá `create_org`) nên
  hai việc không chen nhau lúc commit. Còn một khe hẹp: kiểm gói xảy ra trước khoá nên một lần `create_org` của người nhận hoàn tất
  đúng giữa hai bước có thể làm người nhận vượt số công ty thêm một; chấp nhận vì hiếm và bị chặn ở lần tạo kế.
- **Đổi email người dùng** (`PATCH /users/:id`): mọi điều kiện của phần tổ chức (giá trị `status`, còn chỗ người dùng khi mở khoá) kiểm
  TRƯỚC; phần platform (email + dời gói) chạy trước phần tổ chức, và nếu phần tổ chức vẫn lỗi (đua) thì đổi lại email và gói về như cũ.
- **Gán tay hội thoại Zalo theo SĐT** (`threads::link`, lưu SĐT từ tin nhắn): chỉ báo 403 `plan_limit_contacts` khi THẬT SỰ cần tạo
  khách mới mà hết chỗ (`contacts::Linked::PlanLimit`). SĐT sai hoặc chủ OA đã tắt vẫn báo đúng lỗi gốc (404), không bị che.

Không chặn: dữ liệu mẫu lúc thiết lập (`mod-setup`, 3 khách mẫu), lệnh `seed`.

## Giao diện web

- **Cài đặt › Tổ chức** có MỘT thẻ gói duy nhất: tên gói thực tế, chủ gói (hoặc «gói riêng theo thoả thuận»), hạn dùng (cảnh báo khi
  còn ≤ 7 ngày, báo rõ khi đã hết hạn), khách x/y, người dùng x/y (báo «đang vượt» sau khi hạ gói), số công ty tối đa và các tính
  năng gắn gói chưa có. Dữ liệu lấy từ `service_plan` của `GET /api/v1/org`: `plan` (`free|pro|enterprise|custom`), `label`, `source`
  (`owner|override`), `owner_email`, `expires_at`, `expired`, `limits.{companies,contacts_per_company,users_per_company}`,
  `usage.{contacts,users}`, `missing_features`. Cột `orgs.plan` không còn được đọc. `usage.*` chỉ có số khi giới hạn đang bật VÀ gói có
  trần (khách đếm dừng ở trần + 1, không quét cả bảng); tắt giới hạn hoặc gói không giới hạn ⇒ `null`, thẻ ghi «không giới hạn».
  Cài đặt › Tính năng không còn thẻ gói riêng, chỉ trỏ sang Tổ chức.
- Khi tạo khách/công ty bị chặn, màn hình hiện câu tiếng Việt của máy chủ (mã `plan_limit_*` để giao diện nhận diện).

## Trang quản trị nền tảng

Đường dẫn web `/platform-admin`, nằm ngoài giao diện công ty và không dùng phiên công ty.

### Cấu hình

| Biến môi trường | Ý nghĩa |
|---|---|
| `PLATFORM_ADMIN_EMAILS` | Danh sách email được vào trang admin, cách nhau bằng dấu phẩy, không phân biệt hoa thường. Trống ⇒ không ai đăng nhập được. Có phần tử không phải email ⇒ `trinity serve` và `trinity check-config` báo lỗi và không khởi động. **Không ghi email thật vào repo**: đặt trong môi trường chạy. |
| `PLATFORM_ADMIN_PASSWORD_HASHES` | **Tuỳ chọn**: bật thêm đăng nhập bằng email + mật khẩu (dùng khi chưa gửi được thư OTP, ví dụ SES còn sandbox). Dạng `email:bcrypt_hash`, nhiều mục cách nhau bằng dấu phẩy, tách ở dấu `:` **đầu tiên**. Email phải nằm trong `PLATFORM_ADMIN_EMAILS`, nếu không `trinity serve` / `trinity check-config` báo lỗi và không khởi động. Trống ⇒ tắt hẳn cách này (trang chỉ còn OTP). Chỉ chứa băm, không chứa mật khẩu; **không ghi băm thật vào repo**. Cách tạo băm ở mục «Đăng nhập bằng mật khẩu». |
| `SMTP_HOST`, `MAIL_FROM` (và các biến SMTP còn lại) | Bắt buộc để gửi mã OTP; xem [dang-nhap-khong-mat-khau.md](dang-nhap-khong-mat-khau.md). Chưa cấu hình SMTP thì không gửi được mã và ghi cảnh báo. |
| `APP_PUBLIC_URL` | Bắt đầu bằng `https://` ⇒ cookie phiên admin có cờ `Secure`. |

### Đăng nhập

1. Nhập email quản trị, máy chủ gửi **mã 8 số** (hết hạn sau 10 phút, DB chỉ lưu băm). Cùng lúc máy chủ đặt cookie **nonce**
   ngẫu nhiên (`trinity_pa_otp`, `HttpOnly`, `SameSite=Strict`, chỉ gửi tới `/api/v1/platform-admin`) cho trình duyệt đã xin mã, cho
   MỌI email (kể cả email không phải admin, để phản hồi không lộ gì); DB chỉ giữ băm nonce (`platform_admin_otps.nonce_hash`).
2. Nhập mã. **Mã chỉ nhập được từ đúng trình duyệt đã xin nó**: `otp/verify` đòi cookie nonce khớp mã; thiếu/sai nonce ⇒ 401 cùng một
   câu dù mã đúng. Mỗi mã sai tối đa **5 lần là chết**; số lần sai đếm theo từng mã (theo nonce) và **KHÔNG khoá cả email**: kẻ lạ biết
   email admin xin mã cũng chỉ nhận một nonce riêng của họ (mã gửi về hộp thư admin, họ không thấy), đoán sai chỉ đốt mã của chính họ,
   không đụng mã của admin và không khoá được admin. Xin mã mới không vô hiệu mã nào khác (mỗi mã gắn nonce của trình duyệt xin
   nó), trừ mã cũ chưa dùng của CHÍNH trình duyệt đó: xin mã mới thì mã cũ cùng nonce chết (mỗi trình duyệt chỉ một mã sống). Trình
   duyệt đã có nonce hợp lệ thì giữ nonce khi xin lại. Đăng nhập đúng thì dùng hết mã đó.
   Giới hạn gửi (chỉ đếm mã CHƯA dùng; mã đã đăng nhập xong không bị trừ): mỗi **trình duyệt** (nonce) cách nhau tối thiểu 30 giây và
   tối đa 3 mã mỗi 15 phút; mỗi **email** tối đa 6 mã mỗi 15 phút và **30 mã trong cửa sổ TRƯỢT 24 giờ** (đếm từ chính các dòng mã,
   không có mốc đặt lại; mã già hơn 24 giờ trôi ra thì nhả đúng từng chỗ). Dòng mã giữ 2 ngày rồi dọn.
   **Rủi ro còn lại (chấp nhận, ghi rõ):** (1) kẻ lạ biết email admin vẫn có thể xin dồn cho đến hết trần theo email (6 mã/15 phút, 30
   mã/24 giờ) để chặn admin xin mã trong lúc đó; trần đã nới và chỉ đếm mã chưa dùng nên admin dùng mã đã có vẫn vào được, hạn mức
   tự trôi, và admin có thể dùng email khác trong danh sách; (2) mỗi lần xin của kẻ lạ vẫn gửi một thư vào hộp thư admin (làm ồn
   hộp thư, bị chặn bởi trần theo IP/toàn cục/email); (3) mã 8 số chỉ an toàn nhờ nonce httpOnly + 5 lần/mã + trần IP: ai chiếm được
   cả cookie nonce lẫn thư thì vẫn là admin.
   Ngoài ra có trần theo IP (20 yêu cầu mã, 60 lần thử mã mỗi giờ) và trần **toàn cục** mọi IP/email cho việc XIN mã (200 mỗi giờ;
   vượt ⇒ 429, không phụ thuộc email nên không lộ email nào là admin). **Không có trần toàn cục cho việc nhập mã**, để kẻ lạ không
   làm cạn một hạn mức dùng chung rồi chặn admin thật; chống dò mã dựa vào nonce + 5 lần/mã + trần theo IP.
3. Đúng mã ⇒ phiên admin riêng khoảng **8 giờ** (cookie `trinity_pa`, `HttpOnly`, `SameSite=Strict`, chỉ gửi tới
   `/api/v1/platform-admin`). DB chỉ giữ băm của token. Gỡ email khỏi `PLATFORM_ADMIN_EMAILS` là mất quyền ngay ở yêu cầu kế.

Email không thuộc danh sách nhận **cùng một phản hồi** (không lộ ai là admin) và không có thư nào được gửi. `otp/request` trả
ngay cho mọi email, cùng một đường code, không chờ DB hay SMTP ở luồng yêu cầu: việc cấp mã và gửi thư chạy ở tác vụ nền (và chỉ
với email trong danh sách), nên thời gian đáp không cho dò được email nào là admin.

### Việc làm được

- Danh sách người dùng: email, gói, bật/tắt, số công ty làm chủ, số khách của từng công ty (đếm gom MỘT lần bằng hàm SQL
  `platform_contact_counts`, chỉ gọi được từ kết nối platform, không N+1), ngày tạo; tìm theo email (khớp một
  phần, không phân biệt hoa thường); phân trang (mặc định 25, tối đa 100 mỗi trang).
- Đổi gói, bật/tắt gói và **đặt/xoá hạn gói** của một người dùng. Mỗi lần đổi ghi một dòng vào `platform_admin_audit` (`action` =
  `user_plan` hoặc `user_expiry`; ai đổi, đổi ai, từ gì sang gì, lúc nào), CÙNG giao dịch với việc đổi (không có nhật ký thì không đổi).
- **Tab Công ty**: danh sách công ty (tên, trạng thái, chủ sở hữu, gói thực tế và nguồn, người dùng x/y, khách, ngày tạo; tìm theo
  tên, phân trang) và **đặt/xoá ghi đè gói theo công ty** (`free|pro|enterprise|custom`; `mac_dinh` = theo gói chủ; `null` = xoá dòng).
  Nhật ký `action = "org_plan"` kèm `target_org_id` và giá trị cũ/mới trong `detail`.

Không có công cụ AI (MCP) cho phần admin, và không có tool MCP đổi gói. Có đúng một tool đọc `get_service_plan` (mọi thành viên): gói dịch vụ, hạn mức
và mức dùng khách của công ty hiện tại (cùng dữ liệu `service_plan` của `GET /org`).
Số khách ở danh sách người dùng đếm DỪNG ở trần + 1 theo gói chủ (`platform_contact_counts(org_ids, caps)`); gói Enterprise không đếm
(`contacts` = null, `contacts_unlimited` = true, web ghi «không giới hạn»).

### API

Tất cả khai `public` trong bảng route (tự kiểm cookie admin ở handler; thiếu phiên ⇒ 401):

| Phương thức | Đường dẫn | Việc |
|---|---|---|
| POST | `/api/v1/platform-admin/otp/request` | Gửi mã; luôn trả cùng một câu |
| POST | `/api/v1/platform-admin/otp/verify` | Đổi mã lấy phiên (đặt cookie) |
| POST | `/api/v1/platform-admin/logout` | Xoá phiên |
| GET | `/api/v1/platform-admin/me` | Email của phiên |
| GET | `/api/v1/platform-admin/users?q=&page=&per_page=` | Danh sách người dùng |
| PATCH | `/api/v1/platform-admin/users/plan` | Thân `{ "email", "plan"?, "enabled"?, "expires_at"? }` (cần ít nhất một; `expires_at` là RFC 3339, `null` = xoá hạn) |
| GET | `/api/v1/platform-admin/orgs?q=&page=&per_page=` | Danh sách công ty kèm gói thực tế |
| PATCH | `/api/v1/platform-admin/orgs/plan` | Thân `{ "org_id", "plan" }` (`plan`: `free|pro|enterprise|custom|mac_dinh`, hoặc `null` để xoá ghi đè) |

### Bảng dữ liệu

`user_plans`, `plan_rollout` (mốc ghi NGAY trong migration 0039 bằng `now()` lúc migrate, không phụ thuộc máy chủ khởi động thành công; backfill khởi động chỉ ghi `enterprise` cho người có `created_at` TRƯỚC mốc; mọi đường tạo người dùng mới gồm đăng ký, thêm người dùng, nhận lời mời bằng mật khẩu/mã/Google gọi `ensure_free`), `platform_admin_otps`, `platform_admin_sessions`, `platform_admin_audit` (có `action`, `target_org_id`, `detail`).
Các bảng admin và `plan_rollout` chỉ truy cập được từ kết nối platform (RLS `trinity_platform()`). `user_plans` cho tổ chức đọc gói của chính các thành viên của mình, chỉ platform được ghi.

### Đăng nhập bằng mật khẩu

Khi `PLATFORM_ADMIN_PASSWORD_HASHES` có ít nhất một mục, trang `/platform-admin` hiện sẵn form email + mật khẩu (vẫn có nút «Dùng mã gửi qua email»; OTP hoạt động như cũ).

- `GET /api/v1/platform-admin/methods` ⇒ `{"otp": true, "password": true|false}` (web dùng để quyết định hiện form; không nêu email nào có mật khẩu).
- `POST /api/v1/platform-admin/password/login` với `{"email", "password"}`: so bcrypt; đúng ⇒ cùng phiên và cùng cookie `trinity_pa` (8 giờ) như OTP. Email lạ, email không có băm, mật khẩu sai ⇒ cùng một 401 («Email hoặc mật khẩu không đúng.»); email không có băm vẫn tốn một lần so bcrypt giả để thời gian đáp không lộ ra.
- Giới hạn: mỗi IP 30 lần/giờ, mỗi cặp email+IP 8 lần/giờ, quá ⇒ 429 (kể cả khi nhập đúng). Lần sai chỉ tính vào IP của người thử nên không khoá được admin từ IP khác. Luồng OTP không dùng Turnstile nên luồng này cũng không.
- Gỡ email khỏi `PLATFORM_ADMIN_EMAILS` là mất quyền ngay (cả phiên đang mở lẫn đăng nhập mật khẩu).

Tạo băm (nhập mật khẩu ẩn, không để lại trong lịch sử lệnh; mật khẩu tối đa 72 byte):

```sh
read -rs PW && htpasswd -bnBC 10 "" "$PW" | tr -d ':\n' | sed 's/^\$2y/$2b/'; unset PW
```

Đặt vào môi trường chạy dạng `PLATFORM_ADMIN_PASSWORD_HASHES=admin@ví-dụ.com:$2b$10$...` (nhiều người: nối bằng dấu phẩy). Băm có ký tự `$`: trong `docker-compose.yml` nhân đôi thành `$$`, trong tệp `.env` nạp bằng `systemd EnvironmentFile` thì để nguyên. Khởi động lại dịch vụ để nhận biến.

## Vận hành

1. Đặt `PLATFORM_ADMIN_EMAILS` và SMTP (và `PLAN_LIMITS_ENABLED=true` nếu muốn áp giới hạn) trong môi trường chạy, khởi động lại.
2. Vào `/platform-admin`, đăng nhập bằng mã nhận qua email (hoặc bằng mật khẩu nếu đã đặt `PLATFORM_ADMIN_PASSWORD_HASHES`).
3. Tìm người dùng theo email, chọn gói trong danh sách (đổi có hiệu lực ngay cho mọi công ty người đó làm chủ; hạn kênh trễ tối đa 30 giây).
4. Gói tắt (bỏ chọn «Bật») hoặc quá hạn ⇒ người đó rơi về hạn mức Free mà không mất dữ liệu. Gia hạn: đặt lại ngày ở cột «Hạn gói».
5. Hợp đồng riêng cho một công ty: tab «Công ty», chọn «Ghi đè gói»; «Xoá ghi đè» trả công ty về gói của chủ.
