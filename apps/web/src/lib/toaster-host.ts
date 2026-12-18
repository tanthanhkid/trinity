import { useSyncExternalStore } from 'react'

/*
 * Ai đang gắn `<Toaster />` (sonner) — KHÔNG import sonner ở đây (file nằm trong JS tải lần đầu của mọi trang).
 *
 * sonner không xếp hàng thông báo: `toast()` chỉ tới các `<Toaster />` ĐÃ gắn, gọi trước đó là mất. Nên:
 * - vỏ ứng dụng `(dashboard)/layout.tsx` gắn `<AppToaster shell />` TĨNH, đứng trước nội dung trang (effect của nó chạy trước
 *   effect lúc mở trang, vd thông báo kết quả nối Facebook) — sonner vốn đã nằm trong JS của vỏ ứng dụng;
 * - layout gốc (`app/providers.tsx`) chỉ gắn bản nạp lười cho trang ngoài vỏ ứng dụng (đăng nhập, trang bán hàng, chính sách…),
 *   và bỏ khi vỏ ứng dụng đã có (không hiện đôi);
 * - `lazyToast` (thành phần của layout gốc) chờ tới khi có `<Toaster />` rồi mới gọi `toast`.
 */
let mounted = false
let resolveReady: () => void = () => {}
const ready = new Promise<void>((r) => {
  resolveReady = r
})
let shellHosts = 0
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** Gọi trong effect của thành phần bọc `<Toaster />` (effect cha chạy sau effect con ⇒ sonner đã đăng ký nghe). */
export function markToasterMounted(): void {
  mounted = true
  resolveReady()
}

export function isToasterMounted(): boolean {
  return mounted
}

/** Xong khi đã có `<Toaster />`, hoặc hết `timeoutMs`. */
export function whenToasterReady(timeoutMs: number): Promise<void> {
  return Promise.race([ready, new Promise<void>((r) => setTimeout(r, timeoutMs))])
}

/** Vỏ ứng dụng gắn `<Toaster />` của mình; trả hàm gỡ. */
export function registerShellToaster(): () => void {
  shellHosts++
  notify()
  return () => {
    shellHosts--
    notify()
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useHasShellToaster(): boolean {
  return useSyncExternalStore(subscribe, () => shellHosts > 0, () => false)
}
