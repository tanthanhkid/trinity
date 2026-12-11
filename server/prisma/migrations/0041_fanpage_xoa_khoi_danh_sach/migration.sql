-- «Xoá» Fanpage đã gỡ khỏi màn Kết nối (`POST /facebook/pages/:id/purge`): ẩn dòng Page bằng `archived_at` thay vì DELETE.
-- Vì sao không xoá dòng: không có khoá ngoại nào chặn, nhưng tên Page được đọc bằng join mềm ở nhiều chỗ phải GIỮ —
-- nhãn nguồn khách «Facebook · <Tên Page>» (`contacts.source_page_id`), báo cáo khách mới theo Page, tên Page của hội thoại/
-- bình luận/gửi hàng loạt cũ trong Hộp thư. Xoá dòng thì các chỗ đó mất tên Page. Dòng đã ẩn không hiện ở danh sách Fanpage,
-- không gắn được luật/kịch bản/link chat mới; chọn lại Page đó ở hộp thoại Facebook thì `archived_at` về NULL (nối lại như mới).
-- Chạy lại nhiều lần cho cùng kết quả.
ALTER TABLE "facebook_pages" ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ(3);
COMMENT ON COLUMN "facebook_pages"."archived_at" IS 'Người dùng đã xoá Page (đã gỡ) khỏi danh sách; NULL = còn hiện. Giữ dòng để giữ tên Page cho khách/hội thoại/báo cáo cũ.';
