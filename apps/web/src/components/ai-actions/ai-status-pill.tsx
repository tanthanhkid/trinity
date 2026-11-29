"use client"

import type { ShellBadgeTone } from "@/components/app-shell/badge"
import { AI_ACTION_STATUS_LABEL, type AiActionStatus } from "@/lib/ai-actions"
import { cn } from "@/lib/utils"

/** Màu nhãn trạng thái (cặp token AA): chờ duyệt = vàng, xong = xanh lá, lỗi = đỏ, kết thúc khác = xám. */
export const AI_ACTION_STATUS_TONE: Record<AiActionStatus, ShellBadgeTone> = {
  pending: "amber",
  executing: "blue",
  approved: "green",
  executed: "green",
  rejected: "slate",
  expired: "slate",
  failed: "red",
}

const PILL: Record<AiActionStatus, string> = {
  pending: "bg-ax-warn-soft text-ax-warn",
  executing: "bg-ax-primary-soft text-ax-primary-ink",
  approved: "bg-ax-success-soft text-ax-success",
  executed: "bg-ax-success-soft text-ax-success",
  rejected: "bg-ax-sunken text-ax-ink-2",
  expired: "bg-ax-sunken text-ax-ink-2",
  failed: "bg-ax-danger-soft text-[var(--ax-danger-ink)]",
}

/** Nhãn trạng thái «Ánh xanh»: chấm 6px + chữ 12/600, cao 24, bo 999. */
export function AiStatusPill({ status }: { status: AiActionStatus }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold", PILL[status])}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {AI_ACTION_STATUS_LABEL[status]}
    </span>
  )
}
