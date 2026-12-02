"use client"

import { useEffect, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"

/**
 * Trạng thái điều hướng của Hộp thư nằm HẾT trên URL (tab kênh, bộ lọc, hội thoại / tương tác đang mở), để F5, chép link
 * và nút Back của trình duyệt chạy đúng:
 *   - đổi tab kênh ⇒ thêm một mục lịch sử (Back quay về tab trước, kèm bộ lọc của tab đó);
 *   - đổi bộ lọc / ô tìm ⇒ thay URL tại chỗ (không làm dài lịch sử);
 *   - mở một hội thoại khi chưa mở gì ⇒ thêm một mục lịch sử (điện thoại: Back của máy đóng khung chat toàn màn, về đúng
 *     danh sách); đang mở mà chọn hội thoại khác ⇒ thay tại chỗ. Nút «Quay lại» trong khung chat đi lùi đúng mục đó.
 */
export type UrlPatch = Record<string, string | null | undefined>

/** Ghép bản vá vào query hiện tại (giá trị rỗng/null ⇒ bỏ khoá). Tách riêng để test. */
export function patchQuery(current: string, patch: UrlPatch): string {
  const next = new URLSearchParams(current)
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === "") next.delete(k)
    else next.set(k, v)
  }
  return next.toString()
}

// Mục lịch sử do chính Hộp thư thêm lúc mở hội thoại: chỉ khi đó «Quay lại» mới được `router.back()` (mở thẳng từ link
// thông báo thì không có mục trước thuộc Hộp thư ⇒ thay URL về danh sách).
let openedByPush: string | null = null

export function useInboxUrl() {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const query = params.toString()

  const go = (patch: UrlPatch, mode: "push" | "replace" = "replace") => {
    const qs = patchQuery(query, patch)
    if (qs === query) return
    router[mode](qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  /**
   * Mở / đổi mục đang xem (`key` = tên tham số, vd `hoi_thoai`, `tt`). `siblings` = các khoá cùng chỗ (hội thoại Messenger
   * `hoi_thoai` và bình luận `tt` cùng chiếm khung giữa): đang mở khoá kia thì đổi tại chỗ và bỏ khoá kia.
   */
  const open = (key: string, value: string, siblings: readonly string[] = []) => {
    const clear = Object.fromEntries(siblings.filter((k) => k !== key).map((k) => [k, null]))
    const cur = [key, ...siblings].find((k) => params.get(k))
    if (cur) {
      // Đang mở một mục mà chọn mục khác ⇒ thay tại chỗ; mục lịch sử (nếu do Hộp thư thêm) giờ trỏ mục mới.
      if (openedByPush === `${cur}=${params.get(cur)}`) openedByPush = `${key}=${value}`
      go({ ...clear, [key]: value })
      return
    }
    openedByPush = `${key}=${value}`
    go({ ...clear, [key]: value }, "push")
  }

  /** Đóng mục đang xem: lùi lịch sử nếu chính Hộp thư vừa thêm, không thì bỏ tham số tại chỗ. */
  const close = (key: string) => {
    const cur = params.get(key)
    if (!cur) return
    // Chỉ lùi khi mục đang mở đúng là mục Hộp thư vừa thêm (so cả giá trị: cờ cũ không làm lùi nhầm ra khỏi trang).
    if (openedByPush === `${key}=${cur}`) {
      openedByPush = null
      router.back()
      return
    }
    go({ [key]: null })
  }

  return { params, get: (k: string) => params.get(k), go, open, close }
}

/** Ô tìm gõ mượt: giữ chữ tại chỗ, ghi lên URL sau 300ms; URL đổi từ ngoài (Back, link) ⇒ cập nhật lại ô. */
export function useUrlText(value: string, write: (v: string) => void): [string, (v: string) => void] {
  const [text, setText] = useState(value)
  // Giá trị URL lần cuối đã thấy: khác ⇒ URL vừa đổi (do mình ghi hoặc do Back) ⇒ ô theo URL.
  const [synced, setSynced] = useState(value)
  if (synced !== value) {
    setSynced(value)
    setText(value)
  }
  const writeRef = useRef(write)
  useEffect(() => {
    writeRef.current = write
  })
  useEffect(() => {
    if (text === synced) return
    const t = setTimeout(() => writeRef.current(text), 300)
    return () => clearTimeout(t)
  }, [text, synced])
  return [text, setText]
}
