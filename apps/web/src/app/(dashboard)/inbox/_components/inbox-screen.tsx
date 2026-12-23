"use client"

import { useEffect } from "react"
import dynamic from "next/dynamic"
import { Inbox } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/use-auth"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import type { InboxListControl } from "@/components/inbox/inbox-ui"
import { FacebookHopThu, type FbInboxControl, type FbInboxType } from "./facebook-hop-thu"
import { inboxChannels, pickInboxView, zaloThreadFromUrl } from "./inbox-access"
import { useInboxUrl, useUrlText } from "./use-inbox-url"
import { ModuleIcon } from "@/components/ui/module-icon"
import "@/styles/inbox-ui.css"

/** Hộp thư Zalo OA chỉ mở bằng `?kenh=zalo` hoặc khi tổ chức chỉ có Zalo ⇒ tải khi cần. */
const ZaloOaInbox = dynamic(
  () => import("@/app/(dashboard)/settings/_components/integrations/zalo-oa/zalo-oa-inbox").then((m) => ({ default: m.ZaloOaInbox })),
  { loading: () => <Skeleton className="h-96 rounded-[var(--radius)]" /> },
)

/** Khung 3 cột chiếm gần hết chiều cao màn hình (trừ topbar + tiêu đề). */
const FRAME = "h-[calc(100dvh-11.25rem)] max-h-none min-h-[480px] lg:h-[calc(100dvh-10.75rem)]" // +1.25rem: pt-5 của <main> (#29)

const SUB_LINK = "inline-flex min-h-11 items-center text-ax-ink-2 underline-offset-4 hover:text-ax-ink hover:underline sm:min-h-0"

/** Khung giữa: hội thoại Messenger (`hoi_thoai`) hoặc bình luận (`tt`) — cùng chỗ, mở cái này bỏ cái kia. */
const OPEN_KEYS = ["hoi_thoai", "tt"] as const

/**
 * `?hoi_thoai=` của link thông báo (`9`) và của tab «Tất cả» cũ (`facebook-9`) / khoá dòng Tương tác cũ (`?tt=fb-conv:9`).
 * `?kenh=zalo` ⇒ số trần là hội thoại Zalo, KHÔNG mở nhầm hội thoại Messenger cùng số (vd người không có quyền Zalo).
 */
export function conversationIdFromUrl(hoiThoai: string | null, tt: string | null, kenh: string | null = null): number | null {
  if (kenh === "zalo") return null
  const m = /^(?:facebook-)?(\d{1,10})$/.exec(hoiThoai ?? "") ?? /^fb-conv:(\d{1,10})$/.exec(tt ?? "")
  const n = m ? Number(m[1]) : Number.NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}

/** `?loai=` (tin-nhan | binh-luan) ⇄ loại dòng. */
const TYPE_FROM_PARAM: Record<string, FbInboxType> = { "tin-nhan": "message", "binh-luan": "comment" }
const TYPE_TO_PARAM: Record<FbInboxType, string | null> = { "": null, message: "tin-nhan", comment: "binh-luan" }

/**
 * Hộp thư (`/inbox`) — thiết kế «Tương tác Facebook»: một danh sách Messenger + bình luận của Fanpage đang chọn ở thanh bên.
 * Quyền + công tắc theo `inboxChannels` (không đổi). Mọi trạng thái nằm trên URL (F5, Back, chép link, link thông báo cũ):
 * `hoi_thoai`, `tt`, `loai`, `cho` (cũ: `chua_tra_loi`), `q`; `?kenh=zalo` mở hộp thư Zalo OA cũ.
 */
export function InboxScreen() {
  const { isLoading } = useAuth()
  const { grants, can } = usePermissions()
  const { features } = useOrgFeatures()
  const url = useInboxUrl()
  const channels = inboxChannels(grants, features)
  const kenh = url.get("kenh")
  const tt = url.get("tt")
  const view = pickInboxView(kenh, url.get("hoi_thoai"), channels, tt)
  const zaloId = zaloThreadFromUrl(kenh, url.get("hoi_thoai"), tt)
  // Hộp thư Zalo luôn có `kenh=zalo` trên URL (link `?hoi_thoai=zalo-3` của tab «Tất cả» cũ, tổ chức chỉ có Zalo) để số hội
  // thoại trần không bị hiểu là hội thoại Messenger khi chọn / đóng.
  const normalizeZalo = view === "zalo" && kenh !== "zalo"
  useEffect(() => {
    if (normalizeZalo) url.go({ kenh: "zalo", hoi_thoai: zaloId ? String(zaloId) : null, tt: null })
  })
  const [qText, setQText] = useUrlText(url.get("q") ?? "", (q) => url.go({ q }))
  const unanswered = url.get("cho") === "1" || url.get("chua_tra_loi") === "1"
  const convId = conversationIdFromUrl(url.get("hoi_thoai"), tt, kenh)
  const fbControl: FbInboxControl = {
    type: TYPE_FROM_PARAM[url.get("loai") ?? ""] ?? "",
    onType: (t) => url.go({ loai: TYPE_TO_PARAM[t] }),
    unanswered,
    onUnanswered: (on) => url.go({ cho: on ? "1" : null, chua_tra_loi: null }),
    q: qText,
    onQ: setQText,
    search: url.get("q") ?? "",
    openConversation: convId,
    openComment: tt && !tt.startsWith("fb-conv:") ? tt : null,
    onOpenConversation: (id) => (id === null ? url.close(url.get("tt") ? "tt" : "hoi_thoai") : url.open("hoi_thoai", String(id), OPEN_KEYS)),
    onOpenComment: (key) => (key === null ? url.close("tt") : url.open("tt", key, OPEN_KEYS)),
    onClearFilters: () => url.go({ loai: null, cho: null, chua_tra_loi: null, q: null }),
  }
  const zaloControl: InboxListControl<number> = {
    q: qText,
    onQ: setQText,
    awaiting: unanswered,
    onAwaiting: (on) => url.go({ cho: on ? "1" : null, chua_tra_loi: null }),
    open: normalizeZalo ? null : zaloId,
    onOpen: (id) => (id === null ? url.close("hoi_thoai") : url.open("hoi_thoai", String(id))),
  }

  if (isLoading) return <Skeleton className="h-96 rounded-[var(--radius)]" />

  return (
    <div className="ibx-screen space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h1 className="flex items-center gap-3 text-[22px] font-[650] leading-tight tracking-[-0.02em] text-ax-ink">
          <ModuleIcon module="inbox" size="lg" />
          Hộp thư
        </h1>
        {/* Link phụ, kín đáo (không phải tab): cấu hình Fanpage cho quản trị; hộp thư Zalo OA cho tổ chức còn bật Zalo. */}
        <nav aria-label="Liên quan" className="ml-auto flex flex-wrap items-center gap-x-4 text-[13px]">
          {view === "zalo" && channels.includes("facebook") && <Link href="/inbox" className={SUB_LINK}>Hộp thư Facebook</Link>}
          {view === "facebook" && channels.includes("zalo") && <Link href="/inbox?kenh=zalo" className={SUB_LINK}>Hộp thư Zalo</Link>}
          {view !== null && can("integrations.webhooks") && <Link href="/connections?muc=facebook" className={SUB_LINK}>Kết nối Fanpage</Link>}
        </nav>
      </div>
      {view === null ? (
        <EmptyState module="inbox" variant="ax" icon={Inbox} message="Bạn chưa có quyền xem hộp thư." />
      ) : view === "zalo" ? (
        <ZaloOaInbox key="zalo" control={zaloControl} className={FRAME} />
      ) : (
        <FacebookHopThu key="facebook" control={fbControl} className={FRAME} />
      )}
    </div>
  )
}
