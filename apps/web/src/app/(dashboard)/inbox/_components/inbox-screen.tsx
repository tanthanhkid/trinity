"use client"

import { useEffect } from "react"
import { Inbox } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/use-auth"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { ZaloOaInbox } from "@/app/(dashboard)/settings/_components/integrations/zalo-oa/zalo-oa-inbox"
import type { InboxListControl } from "@/components/inbox/inbox-ui"
import { FacebookHopThu, type FbInboxControl, type FbInboxType } from "./facebook-hop-thu"
import { inboxChannels, pickInboxView } from "./inbox-access"
import { useInboxUrl, useUrlText } from "./use-inbox-url"

/** Khung 3 cột chiếm gần hết chiều cao màn hình (trừ topbar + tiêu đề). */
const FRAME = "h-[calc(100dvh-11.25rem)] max-h-none min-h-[480px] lg:h-[calc(100dvh-10.75rem)]" // +1.25rem: pt-5 của <main> (#29)

/** Khung giữa: hội thoại Messenger (`hoi_thoai`) hoặc bình luận (`tt`) — cùng chỗ, mở cái này bỏ cái kia. */
const OPEN_KEYS = ["hoi_thoai", "tt"] as const

/**
 * `?hoi_thoai=` của link thông báo (`9`) và của tab «Tất cả» cũ (`facebook-9`) / khoá dòng Tương tác cũ (`?tt=fb-conv:9`).
 * `?kenh=zalo` ⇒ số trần là hội thoại Zalo, KHÔNG mở nhầm hội thoại Messenger cùng số (vd người không có quyền Zalo).
 */
export function conversationIdFromUrl(hoiThoai: string | null, tt: string | null, kenh: string | null = null): number | null {
  if (kenh === "zalo") return null
  const m = /^(?:facebook-)?(\d{1,10})$/.exec(hoiThoai ?? "") ?? /^fb-conv:(\d{1,10})$/.exec(tt ?? "")
  const n = m ? Number(m[1]) : NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}

function zaloThreadId(v: string | null): number | null {
  const m = /^(?:zalo-)?(\d{1,10})$/.exec(v ?? "")
  const n = m ? Number(m[1]) : NaN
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
  const { grants } = usePermissions()
  const { features } = useOrgFeatures()
  const url = useInboxUrl()
  const view = pickInboxView(url.get("kenh"), url.get("hoi_thoai"), inboxChannels(grants, features))

  const kenh = url.get("kenh")
  const zaloId = zaloThreadId(url.get("hoi_thoai"))
  // Hộp thư Zalo luôn có `kenh=zalo` trên URL (link `?hoi_thoai=zalo-3` của tab «Tất cả» cũ, tổ chức chỉ có Zalo) để số hội
  // thoại trần không bị hiểu là hội thoại Messenger khi chọn / đóng.
  const normalizeZalo = view === "zalo" && kenh !== "zalo"
  useEffect(() => {
    if (normalizeZalo) url.go({ kenh: "zalo", hoi_thoai: zaloId ? String(zaloId) : null })
  })
  const [qText, setQText] = useUrlText(url.get("q") ?? "", (q) => url.go({ q }))
  const unanswered = url.get("cho") === "1" || url.get("chua_tra_loi") === "1"
  const tt = url.get("tt")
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
    <div className="space-y-4">
      <h1 className="text-[22px] font-[650] leading-tight tracking-[-0.02em] text-ax-ink">Hộp thư</h1>
      {view === null ? (
        <EmptyState variant="ax" icon={Inbox} message="Bạn chưa có quyền xem hộp thư." />
      ) : view === "zalo" ? (
        <ZaloOaInbox key="zalo" control={zaloControl} className={FRAME} />
      ) : (
        <FacebookHopThu key="facebook" control={fbControl} className={FRAME} />
      )}
    </div>
  )
}
