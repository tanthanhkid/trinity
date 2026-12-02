"use client"

/* `"use client"`: trang dùng hook (`useAuth`, `usePermissions`) trong lời chào và các khối theo quyền. */
import { DashboardHome } from "./_components/dashboard-home"
import { DashboardFilterProvider } from "./_components/dashboard-filter-context"

/**
 * Tổng quan «Tương tác Facebook» (thiết kế 12/2026): lời chào + tin đang chờ → dải chỉ số → Cần xử lý | Kết nối của
 * Fanpage này (`_components/dashboard-home.tsx`). Số theo đúng quyền người đang xem (server tự giới hạn).
 */
export default function DashboardPage() {
  return (
    <DashboardFilterProvider>
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 pt-2 md:gap-8 md:pt-5">
        <DashboardHome />
      </div>
    </DashboardFilterProvider>
  )
}
