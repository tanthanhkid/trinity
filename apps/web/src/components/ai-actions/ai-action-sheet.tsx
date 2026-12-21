"use client"

import { useSyncExternalStore } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { AlertTriangle, Bot, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { useAiAction, useAiActions } from "@/hooks/ai-actions/use-ai-actions"
import { formatDateTimeVn } from "@/lib/format"
import type { AiAction } from "@/lib/ai-actions"
import { AiActionDetailPanel, AiActionDetailScreen } from "./ai-action-detail"
import { AiStatusPill } from "./ai-status-pill"

/** Tham số URL mở chi tiết một việc AI làm / đề xuất chờ duyệt ở BẤT KỲ trang nào: `?ai_action=<id>`. */
export const AI_ACTION_PARAM = "ai_action"

export function parseAiActionId(v: string | null | undefined): number | null {
  const n = v && /^\d{1,10}$/.test(v) ? Number(v) : Number.NaN
  return Number.isInteger(n) && n >= 1 && n <= 2_147_483_647 ? n : null
}

/** Danh sách trong khay: `cho-duyet` (đề xuất chờ duyệt) · `tat-ca` (mọi việc AI đã làm, mới nhất trước). */
export const AI_ACTION_LIST = { pending: "cho-duyet", all: "tat-ca" } as const

/** Link mở chi tiết (id) hoặc danh sách ngay tại trang đang đứng (giữ đường dẫn, chỉ thêm `?ai_action=`). */
export function aiActionHref(id: number | "cho-duyet" | "tat-ca", base = "/dashboard"): string {
  return `${base}${base.includes("?") ? "&" : "?"}${AI_ACTION_PARAM}=${id}`
}

function ActionList({ status, onOpen }: { status: "pending" | "done"; onOpen: (a: AiAction) => void }) {
  const list = useAiActions(status)
  const rows = list.data?.pages.flatMap((p) => p.data) ?? []
  return (
    <section aria-label={status === "pending" ? "Đề xuất chờ duyệt" : "Việc AI đã làm"} className="ax-card overflow-hidden">
      <h2 className="border-b border-ax-divider px-[18px] py-3 text-[15px] font-semibold text-ax-ink">
        {status === "pending" ? "Đề xuất của AI chờ bạn duyệt" : "Việc AI đã làm cho bạn"}
      </h2>
      {list.isLoading && <div className="space-y-2 p-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>}
      {list.isError && <p className="px-4 py-4 text-sm text-[var(--ax-danger-ink)]" role="alert">Không tải được hoạt động của AI. Vui lòng thử lại.</p>}
      {list.isSuccess && rows.length === 0 && (
        <EmptyState module="dashboard" variant="ax" icon={Bot} className="m-3" message={status === "pending" ? "Không còn gì chờ bạn duyệt." : "Chưa có việc nào do AI làm."} />
      )}
      <ul>
        {rows.map((a) => (
          <li key={a.id} className="border-t border-ax-divider first:border-t-0">
            <button type="button" onClick={() => onOpen(a)} className="flex w-full items-start gap-3 px-[18px] py-3 text-left hover:bg-ax-hover focus-visible:outline-none focus-visible:shadow-[var(--ax-focus-ring)]">
              <span className="min-w-0 flex-1">
                {/* summary/client_name do AI soạn ⇒ chỉ text node. */}
                <span className="block break-words text-[14px] font-medium leading-snug text-ax-ink">{a.summary}</span>
                <span className="mt-0.5 block text-[13px] text-ax-ink-2">{a.client_name ?? "Ứng dụng AI"} · {a.tool_label} · {formatDateTimeVn(a.created_at)}</span>
              </span>
              <AiStatusPill status={a.status} />
            </button>
          </li>
        ))}
      </ul>
      {list.hasNextPage && (
        <div className="flex justify-center border-t border-ax-divider p-3">
          <Button variant="ax-secondary" size="ax" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {list.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden />} Xem thêm
          </Button>
        </div>
      )}
    </section>
  )
}

function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (cb) => {
      if (typeof window.matchMedia !== "function") return () => {}
      const mql = window.matchMedia("(min-width: 1024px)")
      mql.addEventListener("change", cb)
      return () => mql.removeEventListener("change", cb)
    },
    () => (typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 1024px)").matches : window.innerWidth >= 1024),
    () => false,
  )
}

/**
 * Chi tiết một việc AI đã làm / đề xuất chờ duyệt — khay mở chồng lên trang đang xem (không còn trang «Hoạt động AI» riêng).
 * Mở bằng `?ai_action=<id>` (dòng «AI đã làm gì hôm nay» ở Tổng quan, việc cần duyệt, thông báo, link AI gửi người dùng).
 * Desktop: khay phải; điện thoại: lớp toàn màn có nút Quay lại. Đóng ⇒ bỏ tham số, trang bên dưới giữ nguyên.
 * Duyệt / Từ chối chỉ đi qua phiên web của chính người dùng: AI không có đường tự duyệt (BE kiểm).
 */
export function AiActionSheet() {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const desktop = useIsDesktop()
  const raw = params.get(AI_ACTION_PARAM)
  const id = parseAiActionId(raw)
  const listMode = raw === AI_ACTION_LIST.pending ? "pending" : raw === AI_ACTION_LIST.all ? "done" : null
  const one = useAiAction(id)
  if (id === null && listMode === null) return null

  const close = () => {
    const next = new URLSearchParams(params.toString())
    next.delete(AI_ACTION_PARAM)
    const qs = next.toString()
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }
  const action = one.data && one.data.id === id ? one.data : null
  // Từ danh sách mở một mục = thêm một mục lịch sử (Back quay lại danh sách).
  const openOne = (a: AiAction) => {
    const next = new URLSearchParams(params.toString())
    next.set(AI_ACTION_PARAM, String(a.id))
    router.push(`${pathname}?${next.toString()}`, { scroll: false })
  }

  if (listMode !== null) {
    return (
      <Sheet open onOpenChange={(open) => { if (!open) close() }}>
        <SheetContent side={desktop ? "right" : "bottom"} className="max-h-dvh w-full gap-0 overflow-y-auto ax-page p-4 data-[side=right]:sm:max-w-[560px]">
          <SheetTitle className="sr-only">Hoạt động AI</SheetTitle>
          <ActionList status={listMode} onOpen={openOne} />
        </SheetContent>
      </Sheet>
    )
  }

  if (!desktop && action) return <AiActionDetailScreen key={action.id} action={action} onBack={close} />

  return (
    <Sheet open onOpenChange={(open) => { if (!open) close() }}>
      <SheetContent side={desktop ? "right" : "bottom"} className="w-full gap-0 overflow-y-auto ax-page p-4 data-[side=right]:sm:max-w-[680px]">
        <SheetTitle className="sr-only">Chi tiết việc AI làm</SheetTitle>
        {one.isLoading && <Skeleton className="h-64 rounded-ax-card" />}
        {one.isError && !action && (
          <p className="ax-card mt-8 flex items-center gap-2 px-4 py-4 text-sm text-[var(--ax-danger-ink)]" role="alert">
            <AlertTriangle className="size-4 shrink-0" aria-hidden /> Không tìm thấy mục #{id} (có thể không phải của bạn).
          </p>
        )}
        {action && <AiActionDetailPanel key={action.id} action={action} />}
      </SheetContent>
    </Sheet>
  )
}
