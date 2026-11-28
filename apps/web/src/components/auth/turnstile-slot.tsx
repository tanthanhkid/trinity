"use client"

import { RotateCw } from "lucide-react"
import type { UseTurnstile } from "@/lib/turnstile"

/**
 * Khung của widget Turnstile trong form: rỗng thì không chiếm chỗ (chế độ `interaction-only` chỉ hiện ô kiểm khi Cloudflare
 * cần người dùng bấm). Script không tải được ⇒ một dòng nhỏ + nút "Thử lại", form vẫn bấm được (không khoá cứng).
 */
export function TurnstileSlot({ turnstile }: { turnstile: UseTurnstile }) {
  const { status, retry, container } = turnstile
  if (status === "off") return null
  return (
    <div className="space-y-2">
      <div ref={container} className="flex justify-center empty:hidden" data-testid="turnstile-slot" />
      {status === "error" && (
        <p className="flex items-center justify-between gap-3 text-xs text-muted-foreground" role="status">
          <span>Chưa tải được bước kiểm tra chống spam.</span>
          <button
            type="button"
            onClick={retry}
            className="inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            Thử lại
          </button>
        </p>
      )}
    </div>
  )
}
