"use client"

import { useEffect } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { AI_ACTION_PARAM, AiActionSheet } from "@/components/ai-actions/ai-action-sheet"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { useSetupStatus } from "@/hooks/use-setup-status"
import { isUnderRoute } from "@/lib/route-match"

/** Địa chỉ chỉ thuộc tính năng AI agent: khay `?ai_action=`, `/connections?muc=ai`, trang cũ `/ai-actions`. */
export function isAiAgentLocation(pathname: string, params: URLSearchParams): boolean {
  if (params.has(AI_ACTION_PARAM)) return true
  if (isUnderRoute(pathname, "/ai-actions")) return true
  return isUnderRoute(pathname, "/connections") && params.get("muc") === "ai"
}

/**
 * Cổng tính năng AI agent trong `(dashboard)/layout.tsx`: bật ⇒ gắn khay chi tiết việc AI làm (`?ai_action=`); máy chủ TẮT
 * (`INTEGRATIONS_MCP_ENABLED`) ⇒ không gắn khay, và gõ thẳng URL của tính năng AI thì chuyển về Tổng quan. Còn đang đọc
 * `/setup/status` ⇒ chờ, không chuyển (tránh đá người dùng ra khi máy chủ đang bật).
 */
export function AiAgentGate() {
  const on = useAiAgentEnabled()
  const { isLoading } = useSetupStatus()
  const pathname = usePathname()
  const params = useSearchParams()
  const router = useRouter()
  const blocked = !on && !isLoading && isAiAgentLocation(pathname, new URLSearchParams(params.toString()))
  useEffect(() => {
    if (blocked) router.replace("/dashboard")
  }, [blocked, router])
  return on ? <AiActionSheet /> : null
}
