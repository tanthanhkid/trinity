"use client"

import { Loader2, RotateCw } from "lucide-react"
import type { UseTurnstile } from "@/lib/turnstile"

/**
 * Khung của widget Turnstile trong form: rỗng thì không chiếm chỗ (chế độ `interaction-only` chỉ hiện ô kiểm khi Cloudflare
 * cần người dùng bấm). Script không tải được ⇒ một dòng nhỏ + nút "Thử lại", form vẫn bấm được (không khoá cứng).
 */
export function TurnstileSlot({ turnstile }: { turnstile: UseTurnstile }) {
  const { status, retry, container } = turnstile
  // Khung luôn có (kể cả chưa biết site key) để lượt thử lại sau khi tải lại `/auth/methods` có chỗ dựng widget.
  return (
    <div className="space-y-2 empty:hidden">
      <div ref={container} className="flex justify-center empty:hidden" data-testid="turnstile-slot" />
      {(status === "checking" || status === "interactive") && (
        <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground" role="status" aria-live="polite">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          {status === "interactive" ? "Bấm vào ô kiểm phía trên để tiếp tục." : "Đang kiểm tra bảo mật..."}
        </p>
      )}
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
