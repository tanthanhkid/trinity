import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { ModuleIcon } from "@/components/ui/module-icon"

/**
 * Khối tiêu đề trang dùng chung — cùng dáng thanh trên của màn Khách hàng / Công việc
 * (giao diện mới 10/2026): tiêu đề 22px đậm vừa, badge số liệu cạnh tiêu đề, mô tả
 * 14px chữ phụ, cụm nút bên phải tự xuống dòng ở màn hẹp.
 *
 * Có `module` (khoá phân hệ) thì vẽ ô icon «Ô màu nhạt» (`<ModuleIcon>`, 36px) trước tiêu đề, cùng màu menu trái;
 * `icon` thay icon mặc định của phân hệ (vd tính năng tuỳ biến). Không có `module` thì không vẽ ô icon.
 */
export function ShellPageHeader({
  title,
  module,
  icon,
  badge,
  description,
  actions,
  className,
}: {
  title: ReactNode
  /** Khoá phân hệ (= khoá mục menu) — có thì vẽ ô icon màu phân hệ trước tiêu đề. */
  module?: string
  icon?: LucideIcon
  badge?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      {module && <ModuleIcon module={module} icon={icon} size="lg" />}
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-foreground">
            {title}
          </h1>
          {badge}
        </div>
        {description && (
          <p className="max-w-3xl text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
