import type { ExternalToast } from 'sonner'

/**
 * `toast.*` của sonner nạp lười: dùng ở thành phần nằm trong JS tải lần đầu của MỌI trang (layout gốc), để trang công khai
 * (đăng nhập, trang bán hàng, chính sách) không phải tải sonner khi không có thông báo nào. `<Toaster />` ở
 * `app/providers.tsx` cũng nạp lười. Thành phần trong ứng dụng cứ `import { toast } from 'sonner'` như thường.
 */
export function lazyToast(kind: 'info' | 'warning' | 'error' | 'success', message: string, data?: ExternalToast): void {
  import('sonner')
    .then(({ toast }) => {
      toast[kind](message, data)
    })
    .catch(() => {
      // Thường sonner đã nạp từ lúc `<Toaster />` gắn (ngay sau khi trang hiện) nên import ở đây lấy từ bộ nhớ; chỉ khi chính
      // mã sonner không tải được (mất mạng, bản cũ đã gỡ) mới tới đây — lỗi thì vẫn phải báo người dùng.
      if (kind === 'error' && typeof window !== 'undefined') window.alert(message)
    })
}
