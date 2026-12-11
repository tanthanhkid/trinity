import { Rocket } from "lucide-react"
import type { SetupStatus } from "@trinity/rbac"
import type { MenuItem } from "@/components/nav-config"
import { SETUP_HOME, SETUP_MENU_KEYS } from "@/lib/setup-routes"

/** Mục "Bắt đầu": hướng dẫn người mới — Trinity có gì, việc cần làm tiếp (nối AI, dựng quy trình…). Mở cho mọi người đã đăng nhập (người không phải quản trị thấy lời nhắn chờ). */
export const SETUP_ITEM: MenuItem = {
  key: "bat_dau",
  title: "Bắt đầu",
  icon: Rocket,
  href: SETUP_HOME,
  iconColor: "text-amber-600 dark:text-amber-400",
}

/**
 * Menu theo trạng thái dựng: `chua_dung` ⇒ CHỈ Bắt đầu · Kết nối · Cài đặt; `dang_dung` ⇒ menu theo gói + Bắt đầu lên đầu;
 * `da_dung` ⇒ menu hiện có + Bắt đầu ở cuối (mở lại hướng dẫn người mới), ẩn khi hướng dẫn đã xong hết. Không mutate đầu vào; chạy TRƯỚC lọc RBAC như mọi lớp menu khác.
 */
export function withSetupMenu(items: readonly MenuItem[], status: SetupStatus, onboardingDone = false): readonly MenuItem[] {
  // Đã dựng xong + đi hết hướng dẫn (xong hoặc bỏ qua từng bước) ⇒ ẩn hẳn Bắt đầu (vẫn mở được bằng /bat-dau).
  if (status === "da_dung") return onboardingDone ? items : [...items, SETUP_ITEM]
  if (status === "dang_dung") return [SETUP_ITEM, ...items]
  const keep = new Set<string>(SETUP_MENU_KEYS)
  return [SETUP_ITEM, ...items.filter((i) => keep.has(i.key))]
}
