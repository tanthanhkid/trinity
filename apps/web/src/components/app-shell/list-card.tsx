import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/**
 * Nút trong suốt phủ kín thẻ bấm được (thẻ cha phải có class `click-card`): thẻ mở bằng chuột, chạm,
 * Tab + Enter/Space như một nút thật, mà link/nút/ô chọn con vẫn bấm riêng được (không lồng control vào nút).
 * Nút nằm DƯỚI nội dung (z-index âm trong thẻ `isolation: isolate`): chữ để chuột xuyên qua xuống nút, control con
 * vẽ trên nút nên nhận chạm trước.
 */
export function CardOpenButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="absolute inset-0 -z-10 !m-0 cursor-pointer rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    />
  )
}

/**
 * Thẻ dùng chung cho danh sách dạng thẻ trên điện thoại — 1 thẻ =
 * 1 dòng dữ liệu, dùng cạnh `ShellResponsiveList`. Không tự áp `space-y` giữa
 * các thẻ — bọc ngoài bằng `<div className="space-y-3 sm:hidden">` ở nơi gọi.
 * Có `onClick` ⇒ cả thẻ là một nút mở (tên đọc cho trình đọc màn hình: `openLabel`).
 */
export function ShellListCard({
  children,
  onClick,
  openLabel = "Xem chi tiết",
  className,
}: {
  children: ReactNode
  onClick?: () => void
  openLabel?: string
  className?: string
}) {
  return (
    <div
      className={cn(
        "space-y-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-card p-4 text-sm shadow-[var(--shadow-card)]",
        onClick && "click-card active:bg-muted/40",
        className,
      )}
    >
      {onClick && <CardOpenButton label={openLabel} onClick={onClick} />}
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
