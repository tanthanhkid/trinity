-- Chính sách gói (docs/chinh-sach-goi.md §3, §6): hạn gói theo người dùng và nhật ký cho quản trị công ty.
--
-- - `user_plans.plan_expires_at`: hạn của gói (NULL = không hạn). Quá hạn ⇒ tính Free (dữ liệu giữ; gia hạn là trở lại ngay).
--   Không đổi gói của ai đang có: mọi dòng cũ có hạn NULL.
-- - `platform_admin_audit`: thêm `action` (user_plan | user_expiry | org_plan | email_change), `target_org_id`, `detail`; cho phép
--   `target_email`, `new_plan`, `new_enabled` trống để ghi được việc đặt/xoá ghi đè gói của công ty.
-- Chạy lại nhiều lần cho cùng kết quả.

ALTER TABLE "user_plans" ADD COLUMN IF NOT EXISTS "plan_expires_at" TIMESTAMPTZ(3);
COMMENT ON COLUMN "user_plans"."plan_expires_at" IS 'Hạn của gói; NULL = không hạn. Quá hạn ⇒ tính Free.';

ALTER TABLE "platform_admin_audit" ADD COLUMN IF NOT EXISTS "action" TEXT NOT NULL DEFAULT 'user_plan';
ALTER TABLE "platform_admin_audit" ADD COLUMN IF NOT EXISTS "target_org_id" BIGINT;
ALTER TABLE "platform_admin_audit" ADD COLUMN IF NOT EXISTS "detail" JSONB;
ALTER TABLE "platform_admin_audit" ALTER COLUMN "target_email" DROP NOT NULL;
ALTER TABLE "platform_admin_audit" ALTER COLUMN "new_plan" DROP NOT NULL;
ALTER TABLE "platform_admin_audit" ALTER COLUMN "new_enabled" DROP NOT NULL;
CREATE INDEX IF NOT EXISTS "platform_admin_audit_org_idx" ON "platform_admin_audit" ("target_org_id", "created_at" DESC)
    WHERE "target_org_id" IS NOT NULL;
