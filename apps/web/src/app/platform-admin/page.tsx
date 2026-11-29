import type { Metadata } from "next"
import { PlatformAdminScreen } from "./_components/platform-admin-screen"

export const metadata: Metadata = { title: "Quản trị nền tảng", robots: { index: false, follow: false } }

/** `/platform-admin`: ngoài giao diện công ty, đăng nhập riêng bằng mã gửi qua email (docs/goi-dich-vu.md). */
export default function PlatformAdminPage() {
  return <PlatformAdminScreen />
}
