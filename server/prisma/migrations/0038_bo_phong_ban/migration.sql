-- Bỏ «Phòng ban» (Cài đặt › Phòng ban): sản phẩm hướng tới công ty 1–2 người, tổ chức kiểu Claude Team (Chủ sở hữu / Quản trị
-- viên / Thành viên), không còn cần lớp phòng ban phía trên team. Nhóm (`teams`) vẫn giữ: thành viên có `org_members.team_id`,
-- lọc khách theo nhóm, cột «Nhóm» ở Thành viên.
-- - `teams.department`: nhãn phòng ban của team (chỉ màn Phòng ban dùng) ⇒ bỏ cột. Dữ liệu nhãn BỊ XOÁ (quyết định sản phẩm).
-- - `settings.department_list`: danh sách phòng ban ⇒ xoá dòng.
-- - Mục menu «Hoạt động AI» (`ai_actions`) đã bỏ (việc AI làm nằm ở Tổng quan): gỡ khỏi danh sách ghim.
-- Chạy lại nhiều lần cho cùng kết quả.

ALTER TABLE "teams" DROP COLUMN IF EXISTS "department";

DELETE FROM "settings" WHERE "key" = 'department_list';

UPDATE "users" SET "pinned_menu_keys" = array_remove("pinned_menu_keys", 'ai_actions')
WHERE 'ai_actions' = ANY("pinned_menu_keys");
