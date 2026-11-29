-- Ba vai trò kiểu Claude Team (PR C, docs/thanh-vien.md): bỏ ma trận quyền, trạng thái theo từng tổ chức nằm ở thành viên.
--
-- - `org_members`: thêm `status` (active | locked), `removed_at` (bị xoá khỏi tổ chức; dòng giữ lại để tên người đó còn hiện
--   trên bản ghi cũ), `team_id` (nhóm trong tổ chức). Chép từ `users` cho dữ liệu có sẵn.
-- - View `org_users`: người dùng của tổ chức trong phiên, với `status`/`deleted_at`/`team_id`/`role` theo tư cách thành viên
--   (security_invoker: RLS của người gọi vẫn áp dụng). Mã đọc "người còn hoạt động" đọc view này thay `users`.
-- - Bỏ `roles`, `user_roles`, `role_permissions`, `org_invitations.role_id`, `users.team_id`, `users.manager_id`, khoá
--   `owner_user_id` trong `settings` (chủ sở hữu là `org_members.role = 'owner'`). `rbac_audit_log` giữ làm nhật ký thay đổi
--   thành viên (đổi vai trò, xoá, chuyển quyền chủ).
-- - `orgs`: thêm `deleted_at` (xoá tổ chức = `status = 'deleted'`, không xoá dữ liệu).
-- Sao lưu (`pg_dump`) trước khi chạy trên bản có dữ liệu thật: bảng vai trò bị xoá hẳn.

-- ---------------------------------------------------------------------------------------------- org_members
ALTER TABLE "org_members" ADD COLUMN IF NOT EXISTS "status" VARCHAR(16) NOT NULL DEFAULT 'active';
ALTER TABLE "org_members" ADD COLUMN IF NOT EXISTS "removed_at" TIMESTAMPTZ(3);
ALTER TABLE "org_members" ADD COLUMN IF NOT EXISTS "team_id" INTEGER;
ALTER TABLE "org_members" DROP CONSTRAINT IF EXISTS "org_members_status_check";
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_status_check" CHECK ("status" IN ('active', 'locked'));

UPDATE "org_members" m SET
    "status" = CASE WHEN u."status" = 'active' THEN 'active' ELSE 'locked' END,
    "removed_at" = u."deleted_at",
    "team_id" = CASE WHEN EXISTS (SELECT 1 FROM "teams" t WHERE t."id" = u."team_id" AND t."org_id" = m."org_id")
                     THEN u."team_id" END
FROM "users" u
WHERE u."id" = m."user_id";

ALTER TABLE "org_members" DROP CONSTRAINT IF EXISTS "org_members_team_id_fkey";
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_team_id_fkey"
    FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "org_members_team_idx" ON "org_members" ("org_id", "team_id");

-- Dữ liệu cũ có thể có chủ sở hữu đã bị khoá/xoá (chọn theo setting cũ): sửa TRƯỚC khi thêm ràng buộc bên dưới. Không xảy
-- ra với 0035 (chủ chỉ là người đang hoạt động), giữ cho chắc.
UPDATE "org_members" SET "status" = 'active', "removed_at" = NULL WHERE "role" = 'owner';

-- Chủ sở hữu không bị khoá hay xoá khỏi tổ chức (phải chuyển quyền chủ trước).
ALTER TABLE "org_members" DROP CONSTRAINT IF EXISTS "org_members_owner_active_check";
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_owner_active_check"
    CHECK ("role" <> 'owner' OR ("status" = 'active' AND "removed_at" IS NULL));

-- Trạng thái khoá/xoá giờ CHỈ nằm ở tư cách thành viên (đã chép ở trên): đặt lại tài khoản, không thì mở khoá/mời lại trong
-- tổ chức không bao giờ có tác dụng với người bị khoá/xoá trước đây. Email đã đổi thành `deleted_…@removed.invalid` của tài
-- khoản xoá cũ giữ nguyên (người đó vào lại bằng lời mời tới email thật, tạo tài khoản mới).
UPDATE "users" SET "status" = 'active', "deleted_at" = NULL WHERE "status" <> 'active' OR "deleted_at" IS NOT NULL;

-- Người dùng được tạo trên kết nối tổ chức (trigger của 0035) giữ nguyên; trạng thái mặc định 'active'.

-- ---------------------------------------------------------------------------------------------- orgs
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ(3);
ALTER TABLE "orgs" ADD COLUMN IF NOT EXISTS "created_by" INTEGER;

-- ---------------------------------------------------------------------------------------------- org_users
CREATE OR REPLACE VIEW "org_users" WITH (security_invoker = true) AS
SELECT u."id", u."email", u."full_name", u."phone", u."avatar_url",
       CASE WHEN m."status" = 'active' AND m."removed_at" IS NULL THEN 'active' ELSE 'locked' END AS "status",
       m."removed_at" AS "deleted_at",
       m."team_id", m."role", m."joined_at", m."last_used_at",
       u."created_at", u."updated_at"
FROM "users" u
JOIN "org_members" m ON m."user_id" = u."id" AND m."org_id" = trinity_org_id();
COMMENT ON VIEW "org_users" IS 'Người dùng của tổ chức trong phiên (app.org_id), trạng thái theo tư cách thành viên.';

-- ---------------------------------------------------------------------------------------------- bỏ ma trận quyền
ALTER TABLE "org_invitations" DROP COLUMN IF EXISTS "role_id";
-- Hiển thị theo vai trò tuỳ biến (bảng việc, đối tượng/khung nhìn tuỳ biến) không còn nghĩa: mọi thành viên thấy hết.
ALTER TABLE "kanban_boards" DROP COLUMN IF EXISTS "visibility_role_ids";
ALTER TABLE "custom_objects" DROP COLUMN IF EXISTS "visible_role_ids";
ALTER TABLE "custom_views" DROP COLUMN IF EXISTS "visible_role_ids";
DROP TABLE IF EXISTS "role_permissions";
DROP TABLE IF EXISTS "user_roles";
DROP TABLE IF EXISTS "roles";
DELETE FROM "settings" WHERE "key" = 'owner_user_id';

ALTER TABLE "users" DROP COLUMN IF EXISTS "manager_id";
ALTER TABLE "users" DROP COLUMN IF EXISTS "team_id";
COMMENT ON COLUMN "users"."status" IS 'Không còn dùng cho quyền truy cập (luôn active). Khoá trong một tổ chức: org_members.status.';
COMMENT ON COLUMN "users"."deleted_at" IS 'Không còn dùng cho quyền truy cập. Xoá khỏi một tổ chức: org_members.removed_at.';

-- Nhật ký thay đổi thành viên (đổi vai trò, xoá khỏi tổ chức, chuyển quyền chủ, lời mời).
COMMENT ON TABLE "rbac_audit_log" IS 'Nhật ký thay đổi thành viên tổ chức: member.role | member.remove | member.lock | org.owner | org.update | org.delete.';
