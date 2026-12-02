"use client"

import { cn } from "@/lib/utils"

/**
 * «Segmented» (thiết kế 12/2026): khay lõm có viền, ô đang chọn nền trắng + viền đậm + bóng. Dùng cho chế độ xem
 * trong cùng màn (7/30 ngày, Danh sách/Lịch, Các bước/Xem trước) — không dùng cho điều hướng giữa màn (đó là `PageTabs`).
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (v: T) => void
  label: string
  className?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("fb-seg", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className="fb-seg-item"
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
