'use client'

import { useEffect } from 'react'
import { Toaster, toast } from 'sonner'
import { markToasterMounted } from '@/lib/toaster-mounted'

/**
 * `<Toaster />` của Trinity — layout gốc nạp LƯỜI (`app/providers.tsx`) để trang công khai không tải sonner khi không có
 * thông báo; gắn một chỗ cố định cho cả phiên (không gắn lại khi đổi trang).
 *
 * sonner không xếp hàng: `toast()` gọi trước khi Toaster đăng ký nghe (vd effect lúc mở trang của màn Kết nối báo kết
 * quả nối Facebook) chỉ nằm trong sổ của sonner, không hiện. Gắn xong thì phát lại các thông báo còn hiệu lực trong sổ
 * (effect cha chạy sau effect con ⇒ Toaster đã nghe). Gọi lại `toast()` với id cũ = cập nhật đúng thông báo đó, không nhân đôi.
 */
export function AppToaster() {
  useEffect(() => {
    markToasterMounted()
    for (const t of toast.getToasts()) {
      if ('dismiss' in t && t.dismiss) continue
      if (!('title' in t)) continue
      toast(t.title as Parameters<typeof toast>[0], { ...t })
    }
  }, [])
  return <Toaster richColors position="top-right" />
}
