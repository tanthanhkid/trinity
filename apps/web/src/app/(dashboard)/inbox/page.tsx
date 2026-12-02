import { Suspense } from "react"
import { InboxScreen } from "./_components/inbox-screen"

/**
 * Hộp thư — tin nhắn Messenger + bình luận của Fanpage đang chọn (Zalo OA chỉ còn mở bằng link cũ `?kenh=zalo`).
 * Quyền theo `inboxChannels`; BE vẫn kiểm quyền từng API. `useSearchParams()` ⇒ bọc Suspense.
 */
export default function InboxPage() {
  return (
    <Suspense fallback={null}>
      <InboxScreen />
    </Suspense>
  )
}
