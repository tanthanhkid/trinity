"use client"

import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorState } from "@/components/ui/error-state"
import { useFacebookPages, type FacebookPageView } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

/** Page đã nối (còn dùng) nhưng chưa có phần đăng bài: Facebook chưa cấp quyền đăng, hoặc người nối không có vai trò đăng nội dung. */
export function pagesWithoutPosting(pages: FacebookPageView[] | undefined): FacebookPageView[] {
  return (pages ?? []).filter((p) => !p.disconnected && p.is_active && p.posting !== "on")
}

/**
 * Soạn bài chưa có kênh đăng. Phân biệt: chưa nối gì / đã nối Page nhưng chỉ nhận tin nhắn (không đăng được) /
 * không tải được danh sách Page (không báo bừa "chưa nối").
 */
export function NoChannelState({ onGoChannels }: { onGoChannels: () => void }) {
  const pagesQ = useFacebookPages(true)
  if (pagesQ.isError) {
    return <ErrorState title="Không kiểm tra được Page Facebook" error={pagesQ.error} onRetry={() => void pagesQ.refetch()} retrying={pagesQ.isFetching} />
  }
  if (pagesQ.isLoading) return <div className="p-6 text-sm text-ax-ink-3" role="status">Đang kiểm tra kênh…</div>
  const noPost = pagesWithoutPosting(pagesQ.data)
  if (noPost.length > 0) {
    const names = noPost.map((p) => p.name).join(", ")
    return (
      <EmptyState module="social"
        variant="ax"
        title="Page đã nối nhưng chưa đăng bài được"
        message={`${names}: đang nhận tin nhắn nhưng chưa có quyền đăng bài. Nối lại Page, đồng ý quyền đăng bài khi Facebook hỏi, và người nối cần là quản trị hoặc người tạo nội dung của Page.`}
        action={<Button variant="ax-primary" size="ax" onClick={onGoChannels}>Đến mục Kênh</Button>}
      />
    )
  }
  return (
    <EmptyState module="social"
      variant="ax"
      title="Chưa có kênh nào được liên kết"
      message="Liên kết Fanpage Facebook trước, rồi quay lại soạn bài."
      action={<Button variant="ax-primary" size="ax" onClick={onGoChannels}>Đến mục Kênh</Button>}
    />
  )
}
