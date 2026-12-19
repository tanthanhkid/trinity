import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/**
 * Thẻ dùng chung cho danh sách dạng thẻ trên điện thoại — 1 thẻ =
 * 1 dòng dữ liệu, dùng cạnh `ShellResponsiveList`. Không tự áp `space-y` giữa
 * các thẻ — bọc ngoài bằng `<div className="space-y-3 sm:hidden">` ở nơi gọi.
 */
export function ShellListCard({
  children,
  onClick,
  className,
}: {
  children: ReactNode
  onClick?: () => void
  className?: string
}) {
  const base = "space-y-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-card p-4 text-sm shadow-[var(--shadow-card)]"
  if (!onClick) return <div className={cn(base, className)}>{children}</div>
  // Thẻ bấm được: role/tabIndex/Enter-Space để dùng được bằng bàn phím (không đổi thẻ
  // sang <button> vì bên trong có thể có nút con).
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault()
          onClick()
        }
      }}
      className={cn(base, "cursor-pointer active:bg-muted/40", className)}
    >
      {children}
    </div>
  )
}

/** 1 dòng "nhãn — giá trị" bên trong `ShellListCard` (label trái, value phải). */
export function ShellListCardRow({
  label,
  value,
  className,
}: {
  label: ReactNode
  value: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3", className)}>
      <span className="shrink-0 whitespace-nowrap text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right font-medium">{value}</span>
    </div>
  )
}
