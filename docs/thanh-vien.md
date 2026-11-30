# Tổ chức, thành viên và ba vai trò

Trinity phân quyền theo mô hình Claude Team: mỗi người có **một vai trò trong mỗi tổ chức** (`org_members.role`), một tài
khoản thuộc được nhiều tổ chức. Không có ma trận quyền, không có vai trò tuỳ biến, không có phạm vi theo cây quản lý: mọi
thành viên thấy và làm việc trên **toàn bộ dữ liệu nghiệp vụ** của tổ chức (Row Level Security của Postgres cô lập các tổ
chức với nhau, xem [multi-tenant.md](multi-tenant.md)).

## Ba vai trò

| Vai trò | Mã | Làm được |
|---|---|---|
| **Chủ sở hữu** (đúng một người) | `owner` | Mọi việc của Quản trị; chuyển quyền chủ; xoá tổ chức. Không ai khoá, xoá hay hạ vai trò được; không tự rời tổ chức (chuyển quyền chủ trước). |
| **Quản trị** | `admin` | Mọi việc của Thành viên; mời/xoá thành viên, đổi vai trò, thu hồi lời mời; cài đặt tổ chức; kết nối kênh cấp tổ chức; xuất toàn bộ dữ liệu. |
| **Thành viên** | `member` | Mọi việc trên dữ liệu: khách, deal, việc kanban, bảng tin (sửa/xoá bài của mình), sản phẩm, POS, bản ghi tuỳ biến, trả lời hộp thư, đăng bài mạng xã hội, gửi tin hàng loạt, báo cáo, nối AI của chính mình. |

Người dùng (giao diện, API) luôn thấy SĐT đầy đủ. Dữ liệu trả cho AI (công cụ cho trợ lý AI) luôn che SĐT, không có công cụ
xoá, và việc công khai phải có `confirmed_by_user`.

## Giao diện web

Hướng dẫn cho người dùng; mọi màn có bản máy tính và bản điện thoại (bảng thành viên thành danh sách thẻ).

**Cài đặt › Tổ chức.** Quản trị viên sửa tên và logo (địa chỉ ảnh); Thành viên chỉ xem. Chủ sở hữu có thêm «Vùng nguy hiểm»:
*Chuyển quyền chủ* (chọn thành viên, xác nhận; người nhận thành Chủ sở hữu, bạn thành Quản trị viên) và *Xoá tổ chức* (gõ đúng
tên tổ chức để xác nhận).

**Cài đặt › Thành viên.** Bảng gồm tên, email, vai trò, ngày tham gia. Dòng Chủ sở hữu ghi «Chủ sở hữu» và không đổi được.
- Quản trị viên: nút *Mời thành viên* (dán nhiều email, ngăn cách bằng dấu phẩy hoặc xuống dòng; chọn Thành viên hoặc Quản trị
  viên), danh sách *Lời mời đang chờ* (Gửi lại, Thu hồi), menu mỗi dòng: *Đổi vai trò*, *Xoá khỏi tổ chức* (chọn người nhận lại
  khách, deal, việc của người bị xoá).
- Thành viên: chỉ xem danh sách và có nút *Rời tổ chức* (Chủ sở hữu phải chuyển quyền chủ trước).

**Menu tài khoản** (chân thanh bên, góc phải thanh trên cùng): tên tổ chức đang dùng, danh sách tổ chức của bạn để chuyển (trang
nạp lại ở Tổng quan của tổ chức đó), *Tạo tổ chức mới* (đặt tên, bạn là Chủ sở hữu và vào luôn), *Rời tổ chức*.

**Rời hoặc xoá tổ chức mà còn tổ chức khác.** Web xin sẵn phiên của tổ chức kế (`POST /orgs/:id/switch`, tổ chức dùng gần nhất) *trước*
khi gọi `POST /org/members/leave` hoặc `DELETE /org`, vì token của tổ chức cũ chết ngay sau lệnh; xong thì vào thẳng tổ chức đó,
không phải đăng nhập lại. Không còn tổ chức nào thì web đổi refresh token lấy phiên «chưa có công ty» (xem dưới) và vào màn
`/chua-co-cong-ty`, không đăng xuất.

**Chưa có công ty (không bao giờ bị kẹt ngoài).** Đăng nhập ĐÚNG (mật khẩu, mã email, Google) mà không còn công ty hoạt động nào
(đã rời, bị xoá, bị khoá, công ty bị xoá) thì vẫn thành công: phản hồi có `no_org: true`, `locked_org` (tên công ty đang khoá, nếu
có) và cặp token RIÊNG (`type` = `no_org` / `no_org_refresh`, không có công ty; refresh 24 giờ). Guard thường từ chối loại token này
(và realtime), nên nó không gọi được API công ty nào; chỉ các route `GET /auth/no-org/me` (hồ sơ tối thiểu, gói thực tế, số công ty
còn tạo được, lời mời đang chờ), `POST /auth/no-org/orgs` (tạo công ty, kiểm hạn mức gói như `POST /orgs`, trần 20),
`POST /auth/no-org/invitations/:id/accept` (nhận lời mời gửi tới đúng email mình), `POST /auth/no-org/logout` và
`POST /invite/:token/accept` nhận nó. Tạo công ty / nhận lời mời xong ⇒ cấp token công ty bình thường. Sai mật khẩu và email lạ vẫn
cùng một câu; chỉ SAU khi xác thực đúng phản hồi mới khác. Mã email vẫn được gửi cho tài khoản tồn tại dù không còn công ty.
Bị khoá ở công ty X mà còn công ty khác ⇒ vào công ty đó; không còn ⇒ màn «Chưa có công ty» kèm câu "đang bị quản trị công ty X
tạm khoá". `POST /auth/refresh` với token của công ty mà người đó không còn là thành viên hoạt động (rời, bị xoá, bị khoá) cũng trả
phiên công ty khác hoặc phiên «chưa có công ty» thay vì 401 (phiên đã đăng xuất hoặc cấp trước lần đổi mật khẩu vẫn chết).

**Tổ chức bị xoá khi bạn đang dùng.** Các thành viên khác đang mở tổ chức đó: request kế tiếp 401, web gọi `POST /auth/refresh`;
nếu tổ chức của token đã xoá mà người đó còn là thành viên hoạt động của tổ chức khác, máy chủ cấp phiên cho tổ chức dùng gần nhất
của họ (phản hồi như đăng nhập, thêm `org_switched: true`) và web nạp lại Tổng quan. Chỉ áp cho tổ chức **đã xoá**: bị xoá/khoá khỏi
một tổ chức còn sống thì request kế tiếp vẫn 401 ở tổ chức đó, nhưng lần làm mới sau đó xử lý như đoạn «Chưa có công ty»; phiên
đã đăng xuất hoặc cấp trước lần đổi mật khẩu thì không dùng để rơi sang tổ chức khác.

**Dữ liệu tổ chức luôn lấy tươi.** Truy vấn `['org', …]`/`['orgs']` (thông tin tổ chức, thành viên, lời mời, danh sách tổ chức) không
vào cache IndexedDB (`query-persist.ts`), nên nạp lại trang sau khi đổi vai trò/chuyển quyền chủ không hiện vai trò cũ. Mọi thao tác
đổi vai trò, chuyển quyền chủ, xoá thành viên làm mới `org`, `orgs` và `/auth/me`.

**Cài đặt bắt đầu (wizard) là của tổ chức.** Chủ sở hữu/Quản trị đã đi hết hoặc bỏ qua wizard (có dấu `onboarding_done:user:*` của
bất kỳ ai) thì người được mời vào sau, kể cả người đã có tài khoản từ trước, vào thẳng ứng dụng, không thấy lại các bước.

**Trang nhận lời mời `/invite/<token>`** (công khai): hiện tên tổ chức, người mời và vai trò.
- Đã đăng nhập đúng email được mời: bấm *Tham gia*.
- Chưa đăng nhập: *Tiếp tục với Google* (email Google phải là email được mời; chưa có tài khoản thì tạo luôn và nhận lời mời) hoặc nhập họ tên (nếu email chưa có tài khoản) rồi nhận mã 6 số qua email.
- Đăng nhập bằng email khác: báo rõ email được mời (đã che) và nút *Đăng xuất và dùng email được mời*.
- Link hết hạn, đã dùng hoặc đã thu hồi: «Lời mời không dùng được».
Nhận xong, web chuyển thẳng vào tổ chức vừa tham gia (chặn request của trang cũ rồi ghi token mới một lần, không `clearTokens()` giữa chừng nên không còn 401 thoáng qua trên `/bootstrap`). Bản xuất tĩnh dùng trang giữ chỗ `/invite/_`, token đọc từ đường dẫn sau
khi trang nạp (`useRouteParams`).

**Mục Quản trị viên mới thấy.** Với Thành viên, các mục sau ẩn khỏi Cài đặt/Kết nối: Danh mục khách hàng, Trợ lý bán
hàng, Khoá API, Tính năng (gồm cấu trúc đối tượng tuỳ biến), Bản tin, webhook, nút kết nối Fanpage Facebook/Zalo OA (ở trang tổng quan Kết nối nút của Fanpage/Zalo OA chỉ là «Mở» với Thành viên), cấu hình trang bán hàng và nút xuất
dữ liệu. Mở thẳng đường dẫn của mục đó thì thấy «Chỉ Quản trị viên chỉnh được mục này». Máy chủ vẫn là cổng thật (403).

**Mã nguồn.** Vai trò đọc qua `useOrgRole()` (`isAdmin`, `isOwner`, `roleLabel`) và khối `<AdminOnly>`, `<OwnerOnly>`,
`<AdminGate>` ở `apps/web/src/lib/rbac/use-org-role.tsx`. `usePermissions()`/`<Can>` còn lại là lớp tương thích suy từ vai trò
(`grantsForRole`) cho các màn cũ; màn mới không dùng khoá quyền.

## Cách thực thi

- Mỗi route khai mức truy cập `Access::Member | Admin | Owner | Public | Internal` (`server/crates/trinity-http/src/router`),
  cột `access` của `server/contracts/routes.json` ghi đúng mức đó (`trinity check-routes` so hai bên).
- Guard đọc tài khoản **và** tư cách thành viên trong tổ chức của token ở mỗi request (không cache): bị xoá khỏi tổ chức hoặc
  bị khoá trong tổ chức ⇒ 401 `Bạn không còn là thành viên của tổ chức này` ngay request kế tiếp. Socket realtime cũng kiểm
  tư cách thành viên lúc bắt tay và bị ngắt ngay khi người đó bị khoá/xoá (cùng tín hiệu chặn token).
- Vai trò thấp hơn mức route ⇒ 403 `Chỉ Quản trị hoặc Chủ sở hữu của tổ chức làm được thao tác này` (route Admin) hoặc
  `Chỉ Chủ sở hữu của tổ chức làm được thao tác này` (route Owner).
- Trong handler chỉ còn vài luật theo vai trò: bài/bình luận bảng tin của người khác (Admin), đối tượng tuỳ biến đã tắt (Admin
  thấy), webhook ra chỉ gửi khi người tạo còn là Admin, Chủ sở hữu không bị đụng.

## Route chỉ Quản trị / Chủ sở hữu

Danh sách sinh từ `routes.json` (route không ghi ở đây là mức Thành viên hoặc công khai).

**Chỉ Chủ sở hữu**
- `POST /org/transfer-owner`, `POST /members/transfer-owner` — chuyển quyền chủ
- `DELETE /org` — xoá tổ chức
- `DELETE /users/:id/permanent` — API cũ: xoá khỏi tổ chức

**Thành viên và lời mời (Quản trị)**
- `PATCH /org/members/:uid` (vai trò, khoá), `DELETE /org/members/:uid` (xoá, chọn người nhận dữ liệu)
- `GET|POST /org/invitations`, `DELETE /org/invitations/:id`, `POST /org/invitations/:id/resend`
- API cũ: `PUT /members/:id/role`, `DELETE /members/:id`, `GET|POST /auth/invitations`, `GET /auth/invitations/roles`,
  `POST /auth/invitations/:id/revoke`, `POST /users`, `PATCH|DELETE /users/:id`, `PATCH /users/:id/reset-password`,
  `GET /users/:id/password-history`, `PATCH /users/:id/team`

**Cài đặt tổ chức (Quản trị)**
- `PATCH /org` (tên, logo)
- Tính năng, gói, mức dùng: `PUT /settings/org-features`, `PUT /settings/plan`, `GET /settings/usage`, `GET /settings/channel-guard`,
  `GET|PUT /setup/wizard/config`, `POST /setup/build`, `POST /setup/complete`
- Cấu trúc tuỳ biến: `GET|POST /custom-objects`, `PATCH|DELETE /custom-objects/:key`, trường (`POST /custom-objects/:key/fields`,
  `PATCH|DELETE /custom-objects/:key/fields/:fieldKey`, `PUT /custom-objects/:key/fields/order`), mẫu (`GET /custom-objects/templates`,
  `POST /custom-objects/templates/:template/apply`), `POST /custom-objects/formula/preview`; báo cáo tuỳ biến
  (`PUT /reports/custom`, `GET /reports/custom/definitions|presets|sources`, `POST /reports/custom/presets/:key/install`)
- Danh mục và nhóm: `POST /settings/options`, `PATCH|DELETE /settings/options/:id`,
  `POST /management/teams`, `PATCH|DELETE /management/teams/:id`, `POST /management/teams/:id/members`,
  `DELETE /management/teams/:id/members/:userId`, `POST /auth/teams`
- Chấm điểm khách và nhắc việc treo: `PUT /lead-scoring/rules`, `POST /lead-scoring/recompute-all`, `PUT /stale-work/config`,
  `POST /stale-work/run`
- Thông báo và phiên: `GET|POST /templates`, `GET|PATCH|DELETE /templates/:id`, `POST /notifications/send`,
  `PATCH /settings/notification-sound`, `PATCH /auth/settings/single-session`, `GET|PATCH /briefings/config`,
  `POST /briefings/run-now`, `PATCH /integrations/ai-actions/settings`, `PUT /store/settings`

**Kết nối kênh cấp tổ chức (Quản trị)**
- Facebook: `POST /facebook/connect-url`, `PATCH|DELETE /facebook/pages/:id`, `POST /facebook/pages/:id/check`,
  `POST /facebook/pages/:id/admin-guide`
- Zalo OA: `POST /zalo-oa/connect`, `DELETE /zalo-oa/connection`
- Mạng xã hội: `POST /social/accounts/connect-url`, `POST /social/accounts/:id/enable`, `DELETE /social/accounts/:id`,
  `DELETE /social/targets/:id/remote`
- Khoá API: `GET|POST /api-keys`, `GET|DELETE /api-keys/:id`, `POST /api-keys/:id/rotate`
- Webhook ra/vào: mọi route `/integrations/webhooks/*`; nhật ký tích hợp `GET /integrations/audit-logs`

**Xuất toàn bộ dữ liệu (Quản trị)**
- `GET /contacts/export`, `GET /custom-objects/:key/records/export`, `GET /users/export`

Hộp thư Facebook/Zalo (đọc, trả lời tin nhắn và bình luận), gửi tin hàng loạt, kịch bản, link chat, đăng bài, POS, sản phẩm,
báo cáo (kể cả xuất báo cáo) và nối AI của chính mình là mức Thành viên. Cả trung tâm **Marketing** (`/marketing`: đăng bài, trả lời
bình luận, kịch bản, link/QR, gửi Messenger hàng loạt, ZNS, khách theo kênh) là mức Thành viên; nối/ngắt kênh vẫn ở Kết nối và chỉ
Quản trị làm được — trong Marketing, chưa có kênh thì Quản trị thấy nút sang Kết nối, Thành viên thấy lời nhờ Quản trị ([marketing.md](marketing.md)).

## API tổ chức

Tất cả dưới `/api/v1`. Mỗi route có tool AI tương ứng trừ route xoá/huỷ (không có tool xoá) và route cấp token.

| Route | Mức | Việc |
|---|---|---|
| `GET /orgs` | Thành viên | Tổ chức của tôi, kèm vai trò, dùng gần nhất trước; `current_org_id` |
| `POST /orgs` | Thành viên | `{ name }`: tạo tổ chức mới (tôi là Chủ sở hữu, gói đăng ký mặc định, tối đa 20 tổ chức làm chủ); trả token mới như đăng nhập |
| `POST /orgs/:id/switch` | Thành viên | Cấp token mới cho tổ chức `:id` (phải đang là thành viên; không thì 404) |
| `GET /org` | Thành viên | Tổ chức hiện tại: tên, logo, gói thực tế (`service_plan`), số thành viên, Chủ sở hữu, vai trò của tôi |
| `PATCH /org` | Quản trị | `{ name?, logo_url? }` |
| `DELETE /org` | Chủ sở hữu | `{ confirm_name }` đúng tên tổ chức: xoá mềm (`status = 'deleted'`), mọi token của tổ chức hết dùng ngay, dữ liệu giữ |
| `GET /org/members` | Thành viên | Tên, email, vai trò, trạng thái, nhóm, ngày tham gia, lần dùng gần nhất; `max_users` của gói |
| `PATCH /org/members/:uid` | Quản trị | `{ role?: "admin"\|"member", status?: "active"\|"locked" }`; không đụng Chủ sở hữu |
| `DELETE /org/members/:uid` | Quản trị | `{ reassign_to }` bắt buộc: chuyển khách, deal, thẻ kanban, bản ghi tuỳ biến, người nhận mặc định của fanpage/webhook rồi xoá khỏi tổ chức |
| `POST /org/members/leave` | Thành viên (trừ Chủ sở hữu) | Tự rời tổ chức; trả danh sách tổ chức còn lại |
| `POST /org/transfer-owner` | Chủ sở hữu | `{ user_id }`: người nhận thành Chủ sở hữu, chủ cũ thành Quản trị |
| `GET /org/invitations` | Quản trị | `?all=1` gồm cả lời mời đã dùng/huỷ/hết hạn |
| `POST /org/invitations` | Quản trị | `{ emails: [..] \| "a@x, b@y", role: "admin"\|"member" }` (tối đa 50): mỗi email một kết quả (`invited`, `errors`); có mailer thì gửi thư mời |
| `DELETE /org/invitations/:id` | Quản trị | Thu hồi (link chết ngay) |
| `POST /org/invitations/:id/resend` | Quản trị | Token mới (link cũ chết), hạn 7 ngày tính lại, gửi lại thư |
| `GET /invite/:token` | Công khai | Tên tổ chức, người mời, email đã che, vai trò, hạn, email đã có tài khoản chưa |
| `POST /invite/:token/accept` | Công khai | Xem dưới |

`/auth/me` (và phản hồi đăng nhập, làm mới, chuyển/tạo tổ chức) trả `org { id, name, role, role_name }`, `orgs [...]`,
`role`, `isAdmin`, `isOwner`; không còn `permissions`, `roles`, `user.manager_id`.

## Lời mời

- Link `/invite/<token>`: 32 byte ngẫu nhiên, DB chỉ giữ SHA-256, hạn 7 ngày, dùng một lần. Mời lại cùng email thay lời mời cũ.
  Người mời bị hạ xuống Thành viên/bị khoá/bị xoá ⇒ lời mời của họ không nhận được nữa.
- Mỗi lời mời còn nhận được giữ một chỗ trong `maxUsers` của gói (thành viên đang hoạt động + lời mời đang chờ).
- Thư mời đi qua mailer SMTP (Amazon SES), có nút mở link; bản cài không có SMTP thì Quản trị sao chép link trong phản hồi.
- **Nhận lời mời** phải chứng minh đúng email được mời:
  - đang đăng nhập (mã email hay Google) bằng tài khoản có email đó: gửi header `Authorization` — tài khoản đã ở tổ chức khác thì
    thành thành viên của cả hai;
  - chưa đăng nhập: `POST /auth/invitations/send-code { token }` gửi mã 6 số tới email được mời, rồi
    `POST /invite/:token/accept { code, full_name }`; email chưa có tài khoản thì tài khoản được tạo sau bước xác nhận này.
  - Google (#692): `GET /auth/google/start?next=/invite/<token>`; callback thấy email Google **đã xác minh** chưa có tài khoản thì
    nhận đúng lời mời trong `next` (tạo tài khoản, thêm thành viên, gắn danh tính Google, bỏ `next` vì lời mời đã dùng). Đăng
    nhập Google ở `/login` (không `next`, hoặc token đã chết) với email đang có lời mời còn hiệu lực cũng nhận lời mời —
    nhiều tổ chức mời thì lấy lời mời mới nhất (các lời mời kia vẫn chờ). Email Google khác email được mời ⇒ lỗi; không có
    lời mời ⇒ vẫn báo «chưa có tài khoản». Hạn mức gói và dùng một lần do cùng bước nhận như mã email.
  Email khác ⇒ 403. Nhận xong trả token của tổ chức vừa vào.

## Dữ liệu (migration `0036_ba_vai_tro_thanh_vien`)

- `org_members` thêm `status` (`active`/`locked`), `removed_at`, `team_id` — trạng thái khoá/xoá và nhóm giờ **chỉ** nằm ở
  tư cách thành viên của từng tổ chức, chép từ `users` lúc migrate; sau đó `users.status`/`users.deleted_at` được đặt lại
  (không còn dùng cho quyền truy cập), nên mở khoá hay mời lại người bị khoá/xoá trước đây có tác dụng ngay.
- View `org_users` (security_invoker): người của tổ chức trong phiên với `status`/`deleted_at`/`team_id`/`role` theo tư cách
  thành viên; mã đọc "người còn hoạt động" đọc view này.
- Bỏ `roles`, `user_roles`, `role_permissions`, `org_invitations.role_id`, `users.team_id`, `users.manager_id` (cây quản lý),
  khoá `owner_user_id`, cột hiển thị theo vai trò của bảng việc và đối tượng/khung nhìn tuỳ biến. Sao lưu trước khi chạy.
- `rbac_audit_log` giữ làm nhật ký thay đổi thành viên: `member.join`, `member.create`, `member.role`, `member.lock`,
  `member.remove`, `member.leave`, `org.owner`, `org.update`, `org.delete`.
- `orgs` thêm `deleted_at`, `created_by`.
- Xoá khỏi tổ chức không xoá tài khoản (có thể ở tổ chức khác): dòng `org_members` giữ `removed_at` để tên còn hiện trên bản
  ghi cũ. Đổi email, tên, SĐT hay đặt lại mật khẩu của người khác (hồ sơ của tài khoản) chỉ làm được khi tài khoản đó chỉ thuộc
  tổ chức này (409 nếu còn ở tổ chức khác); vai trò, nhóm, khoá là của tư cách thành viên nên luôn sửa được.

## Tests

- `server/crates/mod-users/tests/org_members_http.rs`: member 403 trên từng nhóm route Admin, admin 403 trên route Owner,
  member làm nghiệp vụ trên dữ liệu của người khác, đổi vai trò, chuyển quyền chủ qua lại, rời tổ chức, xoá kèm chuyển dữ liệu,
  người bị xoá mất quyền ngay, quản trị tổ chức A không đụng được thành viên tổ chức B.
- `server/crates/mod-auth/tests/invitations.rs`: mời nhiều email + thư, xem trước, nhận bằng mã (tài khoản mới), người của tổ
  chức khác nhận thành thành viên hai nơi rồi chuyển tổ chức, email khác bị từ chối, gửi lại/huỷ/hết hạn, lời mời chéo tổ chức
  404, hạn mức gói, sửa/xoá tổ chức, đăng ký.
- `server/crates/mod-auth/tests/google_invite.rs`: Google từ trang mời tạo tài khoản + nhận lời mời, từ `/login` nhận lời mời
  mới nhất, khác email / không có lời mời / hết hạn vẫn bị từ chối.
- `server/crates/trinity-http/tests/router_enforce.rs`: Member/Admin/Owner, bị khoá/bị xoá ⇒ 401 ngay.
- `server/contracts/cases/rbac.json`: bảng vai trò × mức route dùng chung TS ↔ Rust.
