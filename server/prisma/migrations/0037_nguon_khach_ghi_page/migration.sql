-- Nguồn khách ghi rõ Page/OA: khách đến từ Facebook (Messenger, bình luận, lead ads) ghi thêm Page nào, khách từ Zalo OA ghi kênh.
-- `source_channel` = 'facebook' | 'zalo_oa'; `source_page_id` = `facebook_pages.id` (kênh facebook; soft-ref, không FK).
-- Tên Page lấy bằng join lúc đọc nên đổi tên Page ở Meta thì danh sách đổi theo.
-- Chạy lại nhiều lần cho cùng kết quả (IF NOT EXISTS; backfill chỉ điền khách chưa có).
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "source_channel" VARCHAR(16);
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "source_page_id" INTEGER;
CREATE INDEX IF NOT EXISTS "contacts_source_page_idx" ON "contacts"("source_page_id");

-- Backfill: khách có nguồn Facebook (nguồn kênh mặc định, hoặc nguồn đã gán cho Page/link chat) lấy Page từ hội thoại sớm nhất,
-- không có hội thoại thì từ phiếu lead ads. Chạy lần lượt theo từng tổ chức (Row Level Security ép cả chủ bảng).
DO $$
DECLARE
  o bigint;
BEGIN
  PERFORM set_config('app.platform', 'on', true);
  FOR o IN SELECT id FROM orgs ORDER BY id LOOP
    PERFORM set_config('app.org_id', o::text, true);
    WITH fb_src AS (
      SELECT id FROM setting_options
       WHERE group_key = 'contact_source'
         AND (value LIKE 'facebook\_%'
              OR id IN (SELECT contact_source_id FROM facebook_pages)
              OR id IN (SELECT source_id FROM facebook_chat_links WHERE source_id IS NOT NULL))
    ), found AS (
      SELECT c.id AS contact_id,
             COALESCE(
               (SELECT p.id FROM facebook_conversations v JOIN facebook_pages p ON p.page_id = v.page_id
                 WHERE v.contact_id = c.id ORDER BY v.created_at ASC, v.id ASC LIMIT 1),
               (SELECT p.id FROM facebook_lead_receipts r JOIN facebook_pages p ON p.page_id = r.page_id
                 WHERE r.contact_id = c.id ORDER BY r.created_at ASC, r.id ASC LIMIT 1)
             ) AS page_id
        FROM contacts c
       WHERE c.source_page_id IS NULL AND c.source_id IN (SELECT id FROM fb_src)
    )
    UPDATE contacts c SET source_channel = 'facebook', source_page_id = f.page_id
      FROM found f WHERE c.id = f.contact_id AND f.page_id IS NOT NULL;
  END LOOP;
END $$;
