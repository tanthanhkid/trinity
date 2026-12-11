"use client"

import { usePathname } from "next/navigation"
import { MessageCircleHeart } from "lucide-react"
import "@/styles/support-fab.css"

/** Fanpage «Phần mềm Trinity» (id 112063448580724) — kênh hỗ trợ của tác giả. */
const SUPPORT_URL = "https://m.me/112063448580724"

/**
 * Nút nổi «Hỗ trợ»: mở Messenger với Fanpage Trinity ở tab mới. Góc phải dưới trên máy tính; trên điện thoại nằm góc trái,
 * trên thanh đáy, và ẩn khi màn đang có thanh thao tác dính đáy (form) để không che nút Lưu. Không hiện ở Hộp thư
 * (khung soạn tin nằm đúng góc đó). Đứng yên — không tự nhúc nhích để khỏi bấm trượt.
 */
export function SupportFab() {
  const pathname = usePathname() ?? ""
  if (pathname.startsWith("/inbox")) return null
  return (
    <a href={SUPPORT_URL} target="_blank" rel="noopener noreferrer" className="sup-fab" aria-label="Nhắn hỗ trợ Trinity qua Messenger" data-testid="support-fab">
      <span className="sup-fab-ico" aria-hidden><MessageCircleHeart className="size-[22px]" /></span>
      <span className="sup-fab-text">Hỗ trợ</span>
    </a>
  )
}
