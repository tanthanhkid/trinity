# Gói dịch vụ và trang quản trị nền tảng

Trinity giới hạn số công ty và số khách hàng theo **gói của từng người dùng** (tính theo email), và có một trang quản trị
nền tảng để người vận hành đổi gói. Gói này khác cột `orgs.plan` (gói tính năng của tổ chức, xem [multi-tenant.md](multi-tenant.md)).

## Bật giới hạn: `PLAN_LIMITS_ENABLED`

Giới hạn gói **mặc định TẮT** (bản tự cài mã nguồn mở: ai cũng như Enterprise). Bản SaaS đặt `PLAN_LIMITS_ENABLED=true` rồi khởi
động lại. Giá trị hợp lệ: `true/1/yes/on` (bật), `false/0/no/off` hoặc để trống (tắt); giá trị khác ⇒ `trinity serve` và
`trinity check-config` báo lỗi. Khi tắt, chỉ việc **chặn** dừng: không công ty/khách nào bị từ chối, web ẩn thẻ gói
(`service_plan.limits_enabled = false`), còn bảng `user_plans`, trang `/platform-admin` và đổi gói vẫn chạy bình thường (nên có
thể chuẩn bị gói trước rồi mới bật).

## Gói và hạn mức

| Gói | Số công ty người đó làm chủ | Số khách hàng mỗi công ty |
|---|---|---|
| `free` | 1 | 50 |
| `pro` | 3 | 5.000 |
| `enterprise` | không giới hạn (xem ghi chú) | không giới hạn |

Ghi chú: mọi người dùng, kể cả Enterprise, vẫn chịu trần cứng 20 công ty làm chủ của API tạo công ty (`MAX_OWNED_ORGS`).

Quy tắc:

- Bảng `user_plans(email, plan, enabled, ...)`, khoá chính là **email chữ thường**. Không có dòng ⇒ coi là `free`.
- **Hạn mức của công ty tính theo gói của chủ sở hữu** (người có vai trò `owner` trong `org_members`). Thành viên và quản trị viên
  không có gói riêng ảnh hưởng tới công ty.
- `enabled = false` ⇒ gói bị tắt, áp hạn mức của `free` (dữ liệu hiện có không bị xoá; chỉ chặn tạo thêm).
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

Mã nằm ở `server/crates/trinity-db/src/plans.rs`: một hàm đếm dùng chung cho mọi module (`contact_limit_hit`), cộng
`assert_contact_capacity` (đường người dùng/API ⇒ lỗi 403) và `has_contact_capacity` (đường tự động ⇒ bỏ qua và ghi cảnh báo).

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
| Facebook Lead Ads (`mod-facebook::leads`) | Ghi biên nhận `plan_limit` KÈM dữ liệu lead (tên, SĐT, email, câu trả lời form ở `facebook_lead_receipts.payload`), trả OK (Meta không gửi lại), không tạo khách. Đọc lại bằng `GET /api/v1/facebook/lead-receipts` (mới nhất trước, tối đa 200) để tạo khách bằng tay sau khi nâng gói |
| Webhook nhận khách vào (`trinity-integrations::webhooks::inbound`) | Trả 200 như thường (không rollback, bên gửi không gửi lại), không tạo khách; dữ liệu giữ ở `webhook_inbound_receipts.payload` (biên nhận không có `external_id` thì sinh khoá `plan_limit:<uuid>`); nhật ký kiểm toán ghi `result = plan_limit`. Khách đã có (cùng SĐT) vẫn được ghép |
| Trang bán hàng (`mod-store::shop`) | Đơn hàng vẫn nhận, không tạo khách và không ghi hoạt động khách |

Không chặn: dữ liệu mẫu lúc thiết lập (`mod-setup`, 3 khách mẫu), lệnh `seed`, khôi phục khách đã xoá mềm.

## Giao diện web

- **Cài đặt › Tổ chức** hiện gói, số khách đã dùng (ví dụ 37 / 50, thanh tiến độ), số công ty tối đa và thông báo khi đủ trần.
  Dữ liệu lấy từ trường `service_plan` của `GET /api/v1/org`.
- Khi tạo khách/công ty bị chặn, màn hình hiện câu tiếng Việt của máy chủ (mã `plan_limit_*` để giao diện nhận diện).

## Trang quản trị nền tảng

Đường dẫn web `/platform-admin`, nằm ngoài giao diện công ty và không dùng phiên công ty.

### Cấu hình

| Biến môi trường | Ý nghĩa |
|---|---|
| `PLATFORM_ADMIN_EMAILS` | Danh sách email được vào trang admin, cách nhau bằng dấu phẩy, không phân biệt hoa thường. Trống ⇒ không ai đăng nhập được. Có phần tử không phải email ⇒ `trinity serve` và `trinity check-config` báo lỗi và không khởi động. **Không ghi email thật vào repo**: đặt trong môi trường chạy. |
| `SMTP_HOST`, `MAIL_FROM` (và các biến SMTP còn lại) | Bắt buộc để gửi mã OTP; xem [dang-nhap-khong-mat-khau.md](dang-nhap-khong-mat-khau.md). Chưa cấu hình SMTP thì không gửi được mã và ghi cảnh báo. |
| `APP_PUBLIC_URL` | Bắt đầu bằng `https://` ⇒ cookie phiên admin có cờ `Secure`. |

### Đăng nhập

1. Nhập email quản trị, máy chủ gửi **mã 6 số** (hết hạn sau 10 phút, DB chỉ lưu băm).
2. Nhập mã. Sai tối đa 5 lần mỗi mã. Xin mã mới **không** vô hiệu mã còn hạn trước đó (chỉ giữ tối đa 2 mã sống, mã cũ hơn bị
   dập), để người khác xin mã dồn không đá văng admin đang nhập; đăng nhập đúng thì mọi mã sống của email bị dùng hết. Gửi lại
   cách nhau tối thiểu 30 giây, tối đa 3 mã mỗi 15 phút mỗi email.
   **Giới hạn xuyên các mã (theo email, cửa sổ 24 giờ):** tổng 10 lần nhập sai hoặc xin quá 10 mã ⇒ email bị **khoá 1 giờ** (xin
   mã không ra thư, nhập mã nào cũng 401 cùng một câu), rồi đếm lại từ 0 (hết khoá không bị khoá lại ngay vì số cũ). Bảng
   `platform_admin_throttle`. Hệ quả cần biết: kẻ biết email admin có thể cố tình khiến admin bị khoá 1 giờ (đánh đổi chống đoán
   mã); admin khác trong danh sách không bị ảnh hưởng.
   Ngoài ra có trần theo IP (20 yêu cầu mã, 60 lần thử mã mỗi giờ) và trần **toàn cục** mọi IP/email (200 yêu cầu mã, 600 lần thử
   mã mỗi giờ; vượt ⇒ 429, không phụ thuộc email nên không lộ email nào là admin).
3. Đúng mã ⇒ phiên admin riêng khoảng **8 giờ** (cookie `trinity_pa`, `HttpOnly`, `SameSite=Strict`, chỉ gửi tới
   `/api/v1/platform-admin`). DB chỉ giữ băm của token. Gỡ email khỏi `PLATFORM_ADMIN_EMAILS` là mất quyền ngay ở yêu cầu kế.

Email không thuộc danh sách nhận **cùng một phản hồi** (không lộ ai là admin) và không có thư nào được gửi. `otp/request` trả
ngay cho mọi email, cùng một đường code, không chờ DB hay SMTP ở luồng yêu cầu: việc cấp mã và gửi thư chạy ở tác vụ nền (và chỉ
với email trong danh sách), nên thời gian đáp không cho dò được email nào là admin.

### Việc làm được

- Danh sách người dùng: email, gói, bật/tắt, số công ty làm chủ, số khách của từng công ty (đếm gom MỘT lần bằng hàm SQL
  `platform_contact_counts`, chỉ gọi được từ kết nối platform, không N+1), ngày tạo; tìm theo email (khớp một
  phần, không phân biệt hoa thường); phân trang (mặc định 25, tối đa 100 mỗi trang).
- Đổi gói và/hoặc bật/tắt gói của một người dùng. Mỗi lần đổi ghi một dòng vào `platform_admin_audit` (ai đổi, đổi ai, từ gì sang
  gì, lúc nào). Ghi nhật ký lỗi chỉ cảnh báo trong log, không làm hỏng thao tác đổi gói.

Không có công cụ AI (MCP) cho phần admin.

### API

Tất cả khai `public` trong bảng route (tự kiểm cookie admin ở handler; thiếu phiên ⇒ 401):

| Phương thức | Đường dẫn | Việc |
|---|---|---|
| POST | `/api/v1/platform-admin/otp/request` | Gửi mã; luôn trả cùng một câu |
| POST | `/api/v1/platform-admin/otp/verify` | Đổi mã lấy phiên (đặt cookie) |
| POST | `/api/v1/platform-admin/logout` | Xoá phiên |
| GET | `/api/v1/platform-admin/me` | Email của phiên |
| GET | `/api/v1/platform-admin/users?q=&page=&per_page=` | Danh sách người dùng |
| PATCH | `/api/v1/platform-admin/users/plan` | Thân `{ "email", "plan"?, "enabled"? }` (cần ít nhất một trong `plan`, `enabled`) |

### Bảng dữ liệu

`user_plans`, `plan_rollout` (mốc backfill khởi động), `platform_admin_otps`, `platform_admin_sessions`, `platform_admin_audit`,
`platform_admin_throttle`. Các bảng admin và `plan_rollout` chỉ truy cập được từ kết nối platform (RLS `trinity_platform()`). `user_plans` cho tổ chức đọc gói của chính các thành viên của mình, chỉ platform được ghi.

## Vận hành

1. Đặt `PLATFORM_ADMIN_EMAILS` và SMTP (và `PLAN_LIMITS_ENABLED=true` nếu muốn áp giới hạn) trong môi trường chạy, khởi động lại.
2. Vào `/platform-admin`, đăng nhập bằng mã nhận qua email.
3. Tìm người dùng theo email, chọn gói trong danh sách (đổi có hiệu lực ngay cho mọi công ty người đó làm chủ).
4. Gói tắt (bỏ chọn «Bật») ⇒ người đó rơi về hạn mức Free mà không mất dữ liệu.
