# Chính sách gói dịch vụ Trinity (bản 30/11/2026)

Tài liệu này là luật chuẩn. Code, giao diện và `docs/goi-dich-vu.md` phải khớp với nó.

## 1. Nguyên tắc

1. **Một khái niệm gói cho khách hàng: gói của NGƯỜI CHỦ** (`user_plans`, theo email). Mọi hạn mức của một công ty
   (khách hàng, số người dùng, tính năng, hạn mức kênh) suy ra từ gói của chủ sở hữu công ty đó.
2. **Ghi đè theo công ty** (`org_plan`) chỉ dành cho hợp đồng riêng do quản trị nền tảng đặt. Không ghi đè ⇒ theo gói chủ.
   Giá trị cũ `mac_dinh` được hiểu là "không ghi đè". Công ty 1 không có dòng ⇒ như cũ (`custom`).
3. **Hạ gói không bao giờ xoá dữ liệu, không đá người ra.** Chỉ chặn TẠO THÊM / BẬT THÊM vượt hạn mức và báo rõ cho chủ.
4. **Tài khoản không bao giờ bị kẹt ngoài.** Đăng nhập đúng thì luôn vào được: hoặc một công ty, hoặc màn «Chưa có công ty».
5. Thông điệp nói đúng sự thật: "bị khoá" chỉ khi quản trị khoá thật; "không còn thuộc công ty" khi đã rời / bị xoá.

## 2. Bảng gói (một nguồn duy nhất trong code)

| | Free | Pro | Enterprise |
|---|---|---|---|
| Số công ty được làm chủ | 1 | 3 | không giới hạn (trần cứng 20) |
| Khách hàng mỗi công ty | 50 | 5.000 | không giới hạn |
| Người dùng mỗi công ty (kể cả lời mời đang chờ) | 3 | 30 | không giới hạn |
| Tính năng gắn gói | không có `ai_briefing`, `lead_scoring`, `stale_reminders`, `online_store` | tất cả | tất cả |
| Kênh Facebook / Zalo OA | có | có | có |
| Tin gửi hàng loạt / ngày | 50 | 1.000 | 5.000 |
| Người nhận tối đa / chiến dịch | 50 | 1.000 | 2.000 |
| Bài đăng / hẹn giờ mỗi ngày | 3 | 40 | 200 |
| Trả lời bình luận tự động / giờ | 20 | 200 | 1.000 |

Số liệu có thể chỉnh sau, nhưng chỉ ở MỘT chỗ trong code.

`PLAN_LIMITS_ENABLED=false` (bản tự cài): mọi công ty như Enterprise, gồm cả số người dùng và tính năng. Hạn mức kênh vẫn
áp mức Enterprise (chống spam / bị Facebook khoá).

## 3. Trạng thái gói

| Trạng thái | Gói thực tế |
|---|---|
| `enabled=true`, chưa hết hạn | gói đã đặt |
| `enabled=false` | Free |
| `plan_expires_at` đã qua | Free (dữ liệu giữ; gia hạn là trở lại ngay) |
| Không có dòng | Free |

- Thêm cột `plan_expires_at` (có thể trống = không hạn) vào `user_plans`. Quản trị nền tảng đặt/xoá hạn.
- Còn ≤ 7 ngày: thẻ gói ở Cài đặt hiện cảnh báo cho chủ và quản trị.
- Chưa có thanh toán tự động: gia hạn do quản trị nền tảng làm tay.

## 4. Hạ gói / vượt hạn mức

| Thứ vượt | Xử lý |
|---|---|
| Số công ty làm chủ | Các công ty đang có vẫn dùng bình thường; không tạo thêm, không nhận thêm quyền chủ. |
| Khách hàng | Giữ hết; chặn tạo/khôi phục thêm; nguồn tự động lưu tin nhưng không tạo khách (như hiện tại). |
| Người dùng | Không ai bị đá; chặn mời mới và mở khoá; thẻ gói báo "đang vượt X/Y". |
| Tính năng gắn gói | Tắt (403 + ẩn menu), cấu hình và dữ liệu giữ nguyên, nâng gói là bật lại. |
| Hạn mức kênh | Áp ngay theo gói mới. |

Nâng gói có hiệu lực ngay (cache gói kênh ≤ 30 giây).

## 5. Vòng đời tài khoản và công ty

| Tình huống | Luật |
|---|---|
| Đăng nhập, còn ≥ 1 công ty đang hoạt động | Vào công ty dùng gần nhất. |
| Đăng nhập, công ty dùng gần nhất đã rời / bị xoá / bị khoá / đã xoá | Vào công ty khác còn hoạt động. |
| Đăng nhập, không còn công ty nào | Đăng nhập THÀNH CÔNG vào màn «Chưa có công ty»: tạo công ty (nếu gói còn chỗ), xem và nhận lời mời đang chờ, đăng xuất. |
| Bị quản trị khoá ở công ty X | Không vào được X. Còn công ty khác ⇒ vào đó. Không còn ⇒ màn «Chưa có công ty», ghi rõ "Bạn đang bị quản trị công ty X tạm khoá". |
| Tự rời công ty cuối cùng / bị xoá khỏi công ty cuối cùng / chủ xoá công ty duy nhất | Web chuyển sang màn «Chưa có công ty» thay vì đăng xuất. |
| Đăng nhập OTP email khi không còn công ty | Vẫn gửi mã (tài khoản tồn tại và không bị khoá toàn cục). |
| Mời lại người đang bị khoá | Chặn 409: "Người này đang bị khoá trong công ty — hãy mở khoá thay vì mời lại." |
| Chuyển quyền chủ | Người nhận phải còn chỗ công ty theo gói, và gói người nhận không thấp hơn gói chủ hiện tại (giữ luật cũ). |
| Đổi email trùng dòng gói đặt sẵn | Giữ gói CAO hơn trong hai dòng, ghi audit. |
| Đăng ký (`SIGNUP_ENABLED`) | Giữ như cũ: tài khoản mới gói Free. |

## 6. Quản trị nền tảng (`/platform-admin`)

- Người dùng: đổi gói, bật/tắt, **đặt/xoá hạn gói** (mới).
- **Công ty (mới):** danh sách (tên, trạng thái, chủ, gói thực tế, người dùng x/y, khách), đặt/xoá ghi đè `org_plan`.
- Mọi thay đổi ghi `platform_admin_audit`.

## 7. Hiển thị

- `GET /org` trả **gói thực tế** của công ty (nguồn: gói chủ hoặc ghi đè), hạn gói, và mức dùng; bỏ đọc cột `orgs.plan` cũ.
- Cài đặt › Tổ chức: một thẻ gói duy nhất (tên gói, chủ gói, hạn, khách x/y, người dùng x/y, tính năng thiếu).
