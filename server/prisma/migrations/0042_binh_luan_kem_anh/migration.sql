-- Luật bình luận Fanpage gửi kèm ảnh/video (issue #749): thêm hai cột tuỳ chọn, không đụng dữ liệu cũ. Chạy lại nhiều lần cho
-- cùng kết quả.
-- public_reply_media: một ẢNH đi kèm câu trả lời công khai (bình luận Facebook không nhận video).
-- private_reply_media: một ảnh hoặc video nhắn riêng qua Messenger.
-- Giá trị: {"key","type","content_type","name"} lấy từ thư viện media (`social_media_assets`); NULL = không kèm.
ALTER TABLE "facebook_comment_rules" ADD COLUMN IF NOT EXISTS "public_reply_media" JSONB;
ALTER TABLE "facebook_comment_rules" ADD COLUMN IF NOT EXISTS "private_reply_media" JSONB;
COMMENT ON COLUMN "facebook_comment_rules"."public_reply_media" IS 'Ảnh kèm trả lời công khai: {key,type,content_type,name} của social_media_assets; NULL = không kèm.';
COMMENT ON COLUMN "facebook_comment_rules"."private_reply_media" IS 'Ảnh/video nhắn riêng: {key,type,content_type,name} của social_media_assets; NULL = không kèm.';
