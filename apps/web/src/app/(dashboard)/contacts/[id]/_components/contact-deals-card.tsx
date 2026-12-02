"use client"

import { ShoppingBag } from "lucide-react"
import { formatDate } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Đơn / giao dịch đã gắn với khách — `GET /contacts/:id` trả sẵn trong `deals` (mới nhất trước). */
export interface ContactDealBrief {
  id: number
  title: string
  status: string
  created_at: string
  assigned_to?: number | null
  assignee?: { full_name?: string | null } | null
}

const STATUS: Record<string, { label: string; tone: string }> = {
  open: { label: "Đang xử lý", tone: "bg-ax-sunken text-ax-ink-2" },
  won: { label: "Đã chốt", tone: "bg-ax-success-soft text-ax-success" },
  lost: { label: "Không thành", tone: "bg-ax-sunken text-ax-ink-3" },
}

/**
 * Đơn người xem được thấy trong hồ sơ, theo quyền `deals.view`: không có quyền ⇒ không có đơn nào; phạm vi «của mình» ⇒ chỉ
 * đơn mình phụ trách; «toàn bộ» ⇒ mọi đơn. Phạm vi nhóm/cây cần dữ liệu nhóm mà hồ sơ không trả ⇒ không hiện (an toàn).
 */
export function visibleDeals(
  deals: readonly ContactDealBrief[] | null | undefined,
  scope: "own" | "team" | "subtree" | "all" | null,
  myId: number | null,
): ContactDealBrief[] {
  if (!deals?.length || !scope) return []
  if (scope === "all") return [...deals]
  if (scope === "own" && myId != null) return deals.filter((d) => d.assigned_to === myId)
  return []
}

export function dealStatusLabel(status: string): string {
  return STATUS[status]?.label ?? status
}

/** Khối «Đơn hàng» trong hồ sơ khách (thiết kế: đơn/giao dịch gộp vào hồ sơ). Chưa có đơn ⇒ không hiện khối. */
export function ContactDealsCard({ deals, className }: { deals: readonly ContactDealBrief[] | null | undefined; className?: string }) {
  if (!deals?.length) return null
  const won = deals.filter((d) => d.status === "won").length
  return (
    <section aria-labelledby="contact-deals" className={cn("ax-card px-5 py-[18px] max-sm:px-4", className)}>
      <h2 id="contact-deals" className="mb-1 flex items-baseline gap-2 text-sm font-bold tracking-[-0.011em] max-sm:text-[15px]">
        Đơn hàng
        <span className="text-xs font-normal text-ax-ink-3">{won > 0 ? `${won} đã chốt · ` : ""}{deals.length} đơn</span>
      </h2>
      <ul>
        {deals.map((d) => {
          const s = STATUS[d.status]
          return (
            <li key={d.id} className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-ax-divider py-2.5 first:border-t-0">
              <span className="grid size-7 place-items-center rounded-full bg-ax-sunken" aria-hidden>
                <ShoppingBag className="size-3.5 text-ax-ink-2" />
              </span>
              <span className="min-w-0">
                <b className="block truncate text-sm font-medium">{d.title}</b>
                <span className="text-xs text-ax-ink-3">
                  {formatDate(d.created_at)}
                  {d.assignee?.full_name ? ` · ${d.assignee.full_name}` : ""}
                </span>
              </span>
              <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", s?.tone ?? "bg-ax-sunken text-ax-ink-2")}>{dealStatusLabel(d.status)}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
