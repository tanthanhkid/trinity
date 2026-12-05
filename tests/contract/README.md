# Test hợp đồng HTTP hộp đen

Chỉ dùng `fetch` tới một địa chỉ gốc; không import mã backend. Từ X06 (backend Node đã gỡ) bộ này chạy trên binary Rust `trinity serve`
và so kết quả với golden đóng băng ở `server/contracts/golden/` (job CI `contract-rust`, `.github/workflows/contract-rust.yml`).

> **Ba vai trò (#688).** Các ca theo mô hình hiện hành: mỗi route khai `access` (`member` | `admin` | `owner` | `public` | `internal`) ở
> `server/contracts/routes.json`; ca từ chối là 401 không token và 403 khi vai trò thấp hơn mức route. Không còn ma trận quyền và phạm vi
> own/team: mọi thành viên thấy toàn bộ dữ liệu tổ chức, người dùng luôn thấy SĐT đầy đủ, tool MCP luôn thấy SĐT che. `grants` của
> `seedUser`/`makeUser` chỉ còn để suy vai trò (có khoá của Quản trị ⇒ `admin`). Tên cụm `sales-payroll` và file `67-`/`68-` giữ tên cũ
> dù lương/nhân sự đã gỡ (#686). Hiện hành: [docs/thanh-vien.md](../../docs/thanh-vien.md), [docs/multi-tenant.md](../../docs/multi-tenant.md).

## Chạy

```bash
# Postgres 16 là đủ; bộ chạy tự dựng/xoá các DB `trinity_contract_*` (CONTRACT_PG_ADMIN_URL trỏ tới server Postgres có quyền tạo DB)
cd server && cargo build --release -p trinity-bin --features test-hooks && cd ..
SERVER_CMD='["server/target/release/trinity"]' \
  pnpm --filter @trinity/contract-tests contract -- --target cmd --mode compare --baseline server/contracts/golden --out /tmp/contract-out
pnpm --filter @trinity/contract-tests contract -- --profile default ...   # một hồ sơ
pnpm --filter @trinity/contract-tests test                                # chỉ test đơn vị bộ chuẩn hoá (không cần Postgres)
```

`SERVER_CMD` là mảng JSON (lệnh + đối số), không chứa lệnh con: bộ chạy tự thêm `migrate`, `seed`, `serve`. Hồ sơ `production` chạy binary
**phát hành** (không có `test-hooks`) đặt ở `SERVER_CMD_PRODUCTION`. Bộ chạy (`run.ts`) dựng DB mẫu (migrate + seed admin), rồi với mỗi hồ sơ tạo DB từ mẫu,
khởi động máy chủ **một lần** với env của hồ sơ, chạy `cases/<hồ sơ>/*.test.ts`, tắt máy chủ. Máy chủ chạy với `TZ=UTC`, cổng 4310
(`CONTRACT_PORT`), env sạch (không đọc `.env`). Nhiều lượt chạy cùng máy: đặt `CONTRACT_PORT` và `CONTRACT_DB_PREFIX` riêng. Bộ chạy từ chối bắt đầu trong
khung 16:50-17:10 UTC (quanh nửa đêm Việt Nam, "hôm nay" đổi giữa lượt).

`--mode record --out <thư mục>` ghi kết quả đã chuẩn hoá thay vì so; `UPDATE_GOLDEN=1` cập nhật golden đã commit. `golden(tên, vai, snap(res))` ghi/so
`<out>/<hồ sơ>/<tên>.<vai>.json`.

## Thêm một ca

1. Tạo `cases/<hồ sơ>/NN-ten.test.ts`; `afterAll(closeDb)`.
2. Seed bằng SQL ở `lib/db.ts` (`seedUser`, `seedContact`, `setSetting`, hoặc `q(...)`). Mốc thời gian luôn **tương đối**: `now() - interval '…'`. Không hằng ngày cứng.
   Bảng nghiệp vụ có `org_id` và RLS: seed qua kết nối chủ bảng như `lib/db.ts` đang làm.
3. Gọi qua `api.get/post/...` (`lib/http.ts`); mỗi lời gọi nên truyền `ip: freshIp()` để không dính giới hạn tốc độ theo IP.
   Cần chạy job hoặc xoá cache: `control.runJob(...)`, `control.flushCache()` (API điều khiển test, không có ở hồ sơ `production`).
4. Golden: `golden('ten-ca', vai, snap(res))`. Trường động đã được chuẩn hoá (`lib/normalize.ts`): id → `<id:n>`, thời điểm gần bây giờ → `<now>`,
   xa hơn → `<time:-3d>`, ngày → `<vn-day:-1>`, token → `<token>`, uuid, email `@contract.test`. Nhãn mới thì thêm vào `Normalizer` và `unit/normalize.test.ts`.
5. Chạy 3 lần và `diff -r` các thư mục `--out` phải trống (thêm `-x coverage`).

## Hồ sơ cấu hình

`profiles/<tên>.env` chỉ gồm biến **khác** `default.env` (một biến trống `X=` nghĩa là đặt rỗng); `cases/<tên>/` chứa ca của hồ sơ đó. Hiện có thư mục ca cho
`default` và `production`; các hồ sơ `integrations-off`, `no-secret-key`, `bad-secret-key`, `no-public-base-url`, `private-targets`, `restricted-origins`,
`fb-forward` có tệp env, ca của chúng nằm trong `cases/default` hoặc chưa viết. Bộ chạy mặc định chỉ chạy hồ sơ nào có thư mục `cases/<tên>/`.

## Máy chủ giả Graph và Zalo

Bộ chạy mở một máy chủ giả (`mock/channels.ts`, cổng 4311 hoặc `CONTRACT_MOCK_PORT`) và trỏ máy chủ Trinity tới nó bằng `FACEBOOK_GRAPH_BASE_URL`,
`ZALO_OAUTH_BASE_URL`, `ZALO_OPENAPI_BASE_URL`, `ZALO_ZNS_BASE_URL`. Mặc định trả thành công; ca test đặt kịch bản lỗi và đọc lời gọi qua `lib/channels.ts`
(`mock.reset()`, `mock.rules(...)`, `graphFail(...)`, `mock.calls()`, `mock.unexpected()`; đường chưa có kịch bản trả 501 và bị coi là lỗi). Seed kênh bằng SQL:
`seedFacebookPage`, `seedFacebookConversation`, `seedZaloConnection`, `seedZaloThread`. Máy chủ giả chạy trong tiến trình bộ chạy nên mọi lệnh con của bộ chạy
phải bất đồng bộ (`spawnSync` làm nó đứng).

## Độ phủ route theo cụm

`call()` ghi mỗi lời gọi vào `<out>/coverage/<hồ sơ>/<pid>.jsonl`; `lib/coverage.ts` ghép với `server/contracts/routes.json` rồi tính, cho từng route của một cụm,
bốn loại ca: **thành công**, **từ chối** (401 không token; thêm 403 khi route cần vai trò Quản trị/Chủ sở hữu), **đầu vào sai** (400), **không tồn tại** (404 với `:id`). Cụm và miễn trừ
có lý do khai ở `coverage-clusters.json`. File `99-coverage-<cụm>.test.ts` chạy cuối hồ sơ `default` và đỏ nếu còn route thiếu loại ca; phải chạy cả hồ sơ, không chạy lẻ file `99-`.

## Webhook vào/ra có chữ ký

`lib/webhook-in.ts` ký payload đúng như nhà cung cấp (Meta: `X-Hub-Signature-256` = HMAC-SHA256 thân thô; Zalo: `X-ZEvent-Signature` = `mac=` + sha256(app_id + thân thô +
timestamp + khoá OA)). Ca `24-webhook-facebook`, `25-webhook-zalo`, `70`-`73` (webhook vào, tích hợp), `30-webhooks-out-config` phủ xác minh, chữ ký, gửi trùng, kênh tắt.
Hồ sơ `fb-forward` kiểm việc chuyển nguyên văn lô của Page chưa nối sang bản cài khác. Ca ghi nhật ký tích hợp dùng bảng ca dùng chung `server/contracts/cases/audit-sanitize.json`.

Chi tiết chuyển từng ca e2e cũ (C06a-C15) nằm ở lịch sử git của tệp này.
