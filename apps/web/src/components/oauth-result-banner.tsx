"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useQueryClient } from "@tanstack/react-query"
import { X } from "lucide-react"
import { OAUTH_EVENT, oauthResultFromParams, stripOAuthParams, takePendingOAuthResult, type OAuthResult } from "@/lib/oauth-result"

const TONE: Record<OAuthResult["kind"], string> = {
  error: "border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100",
  success: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
  info: "border-border bg-muted text-foreground",
}

/**
 * Kết quả liên kết kênh (Facebook…) quay về `?social=…` ở BẤT KỲ màn nào, kể cả khi wizard bắt đầu chiếm toàn màn hình
 * (khi đó trang Kênh không được dựng nên không ai đọc tham số). Hiện thanh báo (đỏ khi lỗi kèm lý do, xanh khi nối được),
 * rồi gỡ tham số và `#_=_` khỏi URL. Màn khác cũng báo qua sự kiện `OAUTH_EVENT` (xem `FacebookReturnHandler`).
 */
export function OAuthResultBanner() {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const qc = useQueryClient()
  const [msg, setMsg] = useState<OAuthResult | null>(null)
  const key = params.toString()
  useEffect(() => {
    const r = oauthResultFromParams(params)
    if (!r) return
    // Đồng bộ từ URL (hệ thống ngoài) sang trạng thái thanh báo.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMsg((prev) => (prev?.detail && !r.detail && prev.kind === r.kind ? prev : r))
    void qc.invalidateQueries({ queryKey: ["social"] })
    void qc.invalidateQueries({ queryKey: ["setup", "wizard"] })
    router.replace(stripOAuthParams(pathname, params))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    const early = takePendingOAuthResult()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (early) setMsg(early)
    const on = (e: Event) => {
      takePendingOAuthResult()
      setMsg((e as CustomEvent<OAuthResult>).detail)
    }
    window.addEventListener(OAUTH_EVENT, on)
    return () => window.removeEventListener(OAUTH_EVENT, on)
  }, [])
  if (!msg) return null
  return (
    <div
      role={msg.kind === "error" ? "alert" : "status"}
      data-testid="oauth-result-banner"
      data-kind={msg.kind}
      className={`fixed inset-x-4 top-4 z-[100] mx-auto flex max-w-2xl items-start gap-3 rounded-xl border p-3 text-sm shadow-lg ${TONE[msg.kind]}`}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p>{msg.text}</p>
        {msg.detail && <p data-testid="oauth-result-detail">{msg.detail}</p>}
      </div>
      <button type="button" aria-label="Đóng thông báo" className="shrink-0 rounded p-1 hover:bg-black/5" onClick={() => setMsg(null)}>
        <X className="size-4" aria-hidden />
      </button>
    </div>
  )
}
