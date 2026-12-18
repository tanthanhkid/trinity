import type { ExternalToast } from 'sonner'
import { isToasterMounted } from './toaster-mounted'

/** Lỗi mà sau chừng này hộp thông báo vẫn chưa gắn (mã `app-toaster` không tải được) ⇒ báo bằng alert. */
const MOUNT_WAIT_MS = 5000

/**
 * `toast.*` của sonner nạp lười, cho thành phần nằm trong JS tải lần đầu của MỌI trang (layout gốc): trang công khai
 * không phải tải sonner khi không có thông báo. Gọi trước khi `<AppToaster />` gắn thì nó phát lại khi gắn xong.
 * Thành phần trong ứng dụng cứ `import { toast } from 'sonner'` như thường.
 */
export function lazyToast(kind: 'info' | 'warning' | 'error' | 'success', message: string, data?: ExternalToast): void {
  const alertIfError = () => {
    if (kind === 'error' && typeof window !== 'undefined') window.alert(message)
  }
  import('sonner')
    .then(({ toast }) => {
      toast[kind](message, data)
      if (!isToasterMounted()) setTimeout(() => !isToasterMounted() && alertIfError(), MOUNT_WAIT_MS)
    })
    // Mã sonner không tải được (mất mạng, bản cũ đã gỡ) ⇒ cũng không có hộp thông báo: lỗi thì vẫn phải báo người dùng.
    .catch(alertIfError)
}
