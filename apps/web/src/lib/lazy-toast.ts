import type { ExternalToast } from 'sonner'

/**
 * `toast.*` của sonner nạp lười, cho thành phần nằm trong JS tải lần đầu của MỌI trang (layout gốc): trang công khai
 * không phải tải sonner khi không có thông báo. Gọi trước khi `<AppToaster />` gắn thì nó phát lại khi gắn xong.
 * Thành phần trong ứng dụng cứ `import { toast } from 'sonner'` như thường.
 */
export function lazyToast(kind: 'info' | 'warning' | 'error' | 'success', message: string, data?: ExternalToast): void {
  import('sonner')
    .then(({ toast }) => toast[kind](message, data))
    .catch(() => {
      // Mã sonner không tải được (mất mạng, bản cũ đã gỡ) ⇒ cũng không có hộp thông báo: lỗi thì vẫn phải báo người dùng.
      if (kind === 'error' && typeof window !== 'undefined') window.alert(message)
    })
}
