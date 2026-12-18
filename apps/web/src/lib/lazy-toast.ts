import type { ExternalToast } from 'sonner'
import { isToasterMounted, whenToasterReady } from './toaster-host'

/**
 * `toast.*` của sonner nạp lười: dùng ở thành phần nằm trong JS tải lần đầu của MỌI trang (layout gốc), để trang công khai
 * (đăng nhập, trang bán hàng, chính sách) không phải tải sonner khi không có thông báo nào. Chờ có `<Toaster />` rồi mới gọi
 * (sonner không xếp hàng thông báo gọi trước khi Toaster gắn, xem `lib/toaster-host.ts`). Thành phần trong ứng dụng cứ
 * `import { toast } from 'sonner'` như thường.
 */
export function lazyToast(kind: 'info' | 'warning' | 'error' | 'success', message: string, data?: ExternalToast): void {
  Promise.all([import('sonner'), whenToasterReady(10_000)])
    .then(([{ toast }]) => {
      if (isToasterMounted()) toast[kind](message, data)
      else fallback(kind, message)
    })
    .catch(() => fallback(kind, message))
}

/** Không có hộp thông báo (mã sonner không tải được — mất mạng, bản cũ đã gỡ): lỗi thì vẫn phải báo người dùng. */
function fallback(kind: string, message: string): void {
  if (kind === 'error' && typeof window !== 'undefined') window.alert(message)
}
