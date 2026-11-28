-- Gỡ lương, nhân sự và chấm công (sản phẩm hướng tới công ty 1–2 người). Chạy cho từng công ty (schema); chạy lại nhiều lần
-- cho cùng kết quả (IF EXISTS). Không bảng nào còn lại có khoá ngoại trỏ vào các bảng này (kiểm trên DB đã migrate);
-- CASCADE chỉ để gỡ khoá ngoại giữa chính các bảng bị xoá. Dữ liệu lương/nhân sự/chấm công BỊ XOÁ: sao lưu (pg_dump) trước khi chạy
-- trên môi trường có dữ liệu thật.

-- Thành viên team trước đây nằm ở employees.team_id (màn Team chỉ sửa cột này); nay là users.team_id. Hồ sơ nhân viên còn hiệu lực
-- thì employees.team_id thắng, kể cả khi đã bị gỡ khỏi team (NULL) hoặc team không còn.
DO $$
BEGIN
    IF to_regclass('employees') IS NOT NULL THEN
        UPDATE users u
        SET team_id = CASE WHEN EXISTS (SELECT 1 FROM teams t WHERE t.id = e.team_id) THEN e.team_id ELSE NULL END
        FROM employees e
        WHERE e.user_id = u.id AND e.deleted_at IS NULL;
    END IF;
END $$;

-- Mục ghim menu của các trang đã gỡ: bỏ khỏi danh sách để lần ghim/bỏ ghim sau không bị từ chối 400.
UPDATE users SET pinned_menu_keys = ARRAY(
    SELECT k FROM unnest(pinned_menu_keys) AS k
    WHERE k NOT IN ('attendance', 'payroll', 'management', 'management_employees', 'management_contracts',
                    'management_job_titles', 'management_recruitment', 'management_workdays')
)
WHERE pinned_menu_keys && ARRAY['attendance', 'payroll', 'management', 'management_employees', 'management_contracts',
                                'management_job_titles', 'management_recruitment', 'management_workdays']::text[];

-- Chấm công
DROP TABLE IF EXISTS "attendance_edits" CASCADE;
DROP TABLE IF EXISTS "attendance_requests" CASCADE;
DROP TABLE IF EXISTS "attendance_records" CASCADE;
DROP TABLE IF EXISTS "attendance_qr_sessions" CASCADE;
DROP TABLE IF EXISTS "login_wifi_check_targets" CASCADE;
-- Lương
DROP TABLE IF EXISTS "payslips" CASCADE;
DROP TABLE IF EXISTS "kpi_results" CASCADE;
DROP TABLE IF EXISTS "kpi_configs" CASCADE;
DROP TABLE IF EXISTS "salary_rule_details" CASCADE;
DROP TABLE IF EXISTS "salary_rules" CASCADE;
DROP TABLE IF EXISTS "salary_components" CASCADE;
DROP TABLE IF EXISTS "insurance_settings" CASCADE;
DROP TABLE IF EXISTS "tax_brackets" CASCADE;
DROP TABLE IF EXISTS "payroll_tax_settings" CASCADE;
-- Nhân sự (employees trỏ tới job_titles và attendance_offices nên xoá trước)
DROP TABLE IF EXISTS "employee_contracts" CASCADE;
DROP TABLE IF EXISTS "employment_periods" CASCADE;
DROP TABLE IF EXISTS "employees" CASCADE;
DROP TABLE IF EXISTS "attendance_offices" CASCADE;
DROP TABLE IF EXISTS "job_titles" CASCADE;
DROP TABLE IF EXISTS "contract_templates" CASCADE;
DROP TABLE IF EXISTS "recruitment_candidates" CASCADE;
DROP TABLE IF EXISTS "recruitment_positions" CASCADE;

-- Quyền của các nhóm này không còn trong danh mục.
DELETE FROM role_permissions
WHERE permission LIKE 'employees.%' OR permission LIKE 'contracts.%' OR permission LIKE 'recruitment.%'
   OR permission LIKE 'attendance.%' OR permission LIKE 'payroll.%';

-- Cấu hình và thông báo của các tính năng đã gỡ.
DELETE FROM settings
WHERE key IN ('attendance_shift_config', 'attendance_request_config', 'attendance_working_saturdays', 'login_wifi_check_enabled');
DELETE FROM notification_templates WHERE event_type = 'payslip.approved';
DELETE FROM notification_logs WHERE event_type = 'payslip.approved';
