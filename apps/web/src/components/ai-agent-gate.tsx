"use client"

import { useEffect } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { AI_ACTION_PARAM, AiActionSheet } from "@/components/ai-actions/ai-action-sheet"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { useSetupStatus } from "@/hooks/use-setup-status"
import { isUnderRoute } from "@/lib/route-match"

/** Địa chỉ chỉ thuộc tính năng AI agent: khay `?ai_action=`, `/connections?muc=ai`. */
export function isAiAgentLocation(pathname: string, params: URLSearchParams): boolean {
  return aiAgentFallback(pathname, params) !== null
}

/**
 * Chỗ chuyển tới khi tính năng AI tắt mà URL thuộc tính năng AI, hoặc null nếu URL không dính AI. Mục AI riêng
 * (`/connections?muc=ai`) ⇒ Tổng quan; trang khác chỉ mang `?ai_action=` ⇒ ở lại trang đó (giữ `#hash`), bỏ tham số.
 * (Trang cũ `/ai-actions` không còn route: máy chủ trả trang 404 tĩnh, ngoài layout này.)
 */
export function aiAgentFallback(pathname: string, params: URLSearchParams, hash = ""): string | null {
  if (isUnderRoute(pathname, "/connections") && params.get("muc") === "ai") return "/dashboard"
  if (!params.has(AI_ACTION_PARAM)) return null
  const rest = new URLSearchParams(params)
  rest.delete(AI_ACTION_PARAM)
  const q = rest.toString()
  return `${pathname}${q ? `?${q}` : ""}${hash}`
}

/**
 * Cổng tính năng AI agent trong `(dashboard)/layout.tsx`: bật ⇒ gắn khay chi tiết việc AI làm (`?ai_action=`); máy chủ TẮT
 * (`INTEGRATIONS_MCP_ENABLED`, `/setup/status` trả `mcp_url` null) ⇒ không gắn khay, và gõ thẳng URL của tính năng AI thì
 * chuyển đi (xem `aiAgentFallback`). Chỉ chuyển khi máy chủ ĐÃ trả lời là tắt — đang tải / lỗi ⇒ đứng yên (chỉ ẩn khay).
 */
export function AiAgentGate() {
  const on = useAiAgentEnabled()
  const { data } = useSetupStatus()
  const pathname = usePathname()
  const params = useSearchParams()
  const router = useRouter()
  const knownOff = data !== undefined && !data.mcp_url
  const target = knownOff ? aiAgentFallback(pathname, new URLSearchParams(params.toString())) : null
  useEffect(() => {
    // `#hash` đọc trong effect (URL đã cập nhật xong), chỉ giữ khi ở lại trang cũ.
    if (target) router.replace(target === "/dashboard" ? target : `${target}${window.location.hash}`)
  }, [target, router])
  return on ? <AiActionSheet /> : null
}
