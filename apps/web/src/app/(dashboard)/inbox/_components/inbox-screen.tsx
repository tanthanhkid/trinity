"use client"

import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Inbox, Settings2 } from "lucide-react"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useAuth } from "@/hooks/use-auth"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button-variants"
import { ZaloOaInbox } from "@/app/(dashboard)/settings/_components/integrations/zalo-oa/zalo-oa-inbox"
import { FacebookInbox } from "@/app/(dashboard)/settings/_components/integrations/facebook-inbox"
import { AllInbox } from "./all-inbox"
import { InteractionsView, type Interaction } from "./interactions-view"
import { INBOX_TAB_LABEL, INBOX_TAB_PARAM, inboxChannels, inboxTabs, pickInboxTab, type InboxTab } from "./inbox-access"
import { useInboxUrl, useUrlText } from "./use-inbox-url"
import { filterFromParams, filterToQuery } from "@/lib/inbox-queries"
import type { InboxListControl } from "@/components/inbox/inbox-ui"

/** Tham số URL của từng tab (đổi tab thì bỏ hết, để tab mới mở sạch). */
const LIST_KEYS = ["hoi_thoai", "q", "cho", "tt", "loai", "nguon", "luat", "chua_tra_loi", "tu", "den"] as const

/** Hội thoại đang mở ở tab Zalo / Facebook: `?hoi_thoai=<id>` (link thông báo cũ vẫn dùng). */
function numId(v: string | null): number | null {
  const n = v && /^\d{1,10}$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}

/** Khung 3 cột chiếm gần hết chiều cao màn hình (trừ topbar + tiêu đề). */
const FRAME = "h-[calc(100dvh-11.25rem)] max-h-none min-h-[480px] lg:h-[calc(100dvh-10.75rem)]" // +1.25rem: pt-5 của <main> (#29)

/** Tab kênh ở đầu cột danh sách — nút 40px, chọn = nền xanh nhạt + chữ xanh đậm (thiết kế: Tất cả / Zalo / Messenger). */
function ChannelTabs({ tabs, active, onPick }: { tabs: readonly InboxTab[]; active: InboxTab; onPick: (t: InboxTab) => void }) {
  if (tabs.length < 2) return null
  return (
    <div className="border-b border-ax-line px-3 pt-3 pb-2">
      <div role="tablist" aria-label="Kênh" className="flex items-center gap-1 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={active === t}
            onClick={() => onPick(t)}
            className={cn(
              "relative h-10 shrink-0 cursor-pointer whitespace-nowrap rounded-[var(--ax-radius-field)] px-3 text-sm transition-colors duration-150 ease-out max-sm:h-11",
              "outline-none focus-visible:shadow-[var(--ax-focus-ring)]",
              active === t ? "bg-ax-primary-soft font-semibold text-ax-primary-ink" : "text-ax-ink-2 hover:bg-ax-hover",
            )}
          >
            {INBOX_TAB_LABEL[t]}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * Hộp thư — mục riêng trên sidebar (trước đây chỉ nằm trong Cài đặt > Kết nối & AI, đường cũ vẫn giữ).
 * Kênh hiện theo ĐÚNG quyền + công tắc của hai hộp thư sẵn có (`inboxChannels`); không API mới.
 * Tab "Tất cả" gộp hai kênh ở phía client; tab Zalo / Facebook dùng nguyên màn hộp thư của từng kênh.
 */
export function InboxScreen() {
  const { isLoading } = useAuth()
  const { grants, can, canAny } = usePermissions()
  const { features } = useOrgFeatures()
  const url = useInboxUrl()
  const tabs = inboxTabs(inboxChannels(grants, features))
  const active = pickInboxTab(url.get("kenh"), tabs)
  const canSettings = canAny("integrations.webhooks", "contacts.update")

  // Đổi tab = một mục lịch sử (Back về tab trước cùng bộ lọc của nó); tab mới mở sạch.
  const pick = (t: InboxTab) => {
    if (t === active) return
    const clear = Object.fromEntries(LIST_KEYS.map((k) => [k, null]))
    url.go({ ...clear, kenh: INBOX_TAB_PARAM[t] }, "push")
  }
  const openConversation = (i: Interaction) => {
    const id = i.ref.conversation_id ?? i.ref.thread_id
    const clear = Object.fromEntries(LIST_KEYS.map((k) => [k, null]))
    url.go({ ...clear, kenh: i.channel === "zalo" ? "zalo" : "facebook", hoi_thoai: id ? String(id) : null }, "push")
  }

  // Ô tìm + «Chưa trả lời» của các tab hội thoại (cùng khoá `q`, `cho=1`).
  const [qText, setQText] = useUrlText(url.get("q") ?? "", (q) => url.go({ q }))
  const listBase = {
    q: qText,
    onQ: setQText,
    awaiting: url.get("cho") === "1",
    onAwaiting: (on: boolean) => url.go({ cho: on ? "1" : null }),
  }
  const numControl: InboxListControl<number> = {
    ...listBase,
    open: numId(url.get("hoi_thoai")),
    onOpen: (id) => (id === null ? url.close("hoi_thoai") : url.open("hoi_thoai", String(id))),
  }
  const keyControl: InboxListControl<string> = {
    ...listBase,
    open: /^(zalo|facebook)-\d{1,10}$/.test(url.get("hoi_thoai") ?? "") ? url.get("hoi_thoai") : null,
    onOpen: (k) => (k === null ? url.close("hoi_thoai") : url.open("hoi_thoai", k)),
  }
  const filter = filterFromParams(url.params)
  // Mở đúng mục cấu hình của tab đang xem (Fanpage chỉ Quản trị viên chỉnh được ⇒ thành viên về trang Kết nối chung).
  const settingsHref =
    active === "zalo" ? "/connections?muc=zalo-oa" : active === "facebook" && can("integrations.webhooks") ? "/connections?muc=facebook" : "/connections"

  if (isLoading) return <Skeleton className="h-96 rounded-[var(--radius)]" />

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-[22px] font-[650] leading-tight tracking-[-0.02em] text-ax-ink">Tương tác</h1>
            <p className="text-[13px] text-ax-ink-2 max-lg:hidden">Bình luận Fanpage, tin nhắn Messenger và Zalo OA ở một chỗ; hồ sơ khách nằm ngay cạnh cuộc chat, sửa xong vẫn đang ở đúng tin nhắn đó.</p>
          </div>
        </div>
        {canSettings && active !== null && (
          <Link href={settingsHref} className={cn(buttonVariants({ variant: "ax-secondary", size: "ax" }), "ml-auto")}>
            <Settings2 className="size-4" aria-hidden />
            Kết nối kênh
          </Link>
        )}
      </div>

      {active === null ? (
        <EmptyState variant="ax" icon={Inbox} message="Bạn chưa có quyền xem hộp thư Zalo OA hay Messenger." />
      ) : active === "interactions" ? (
        <InteractionsView
          key="interactions"
          tabs={<ChannelTabs tabs={tabs} active={active} onPick={pick} />}
          onOpenConversation={openConversation}
          filter={filter}
          onFilter={(f) => url.go(filterToQuery(f))}
          openKey={url.get("tt")}
          onOpenKey={(k) => (k === null ? url.close("tt") : url.open("tt", k))}
        />
      ) : active === "all" ? (
        <AllInbox key="all" className={FRAME} control={keyControl} listTop={<ChannelTabs tabs={tabs} active={active} onPick={pick} />} />
      ) : active === "zalo" ? (
        <ZaloOaInbox key="zalo" control={numControl} className={FRAME} listTop={<ChannelTabs tabs={tabs} active={active} onPick={pick} />} />
      ) : (
        <FacebookInbox key="facebook" control={numControl} className={FRAME} listTop={<ChannelTabs tabs={tabs} active={active} onPick={pick} />} />
      )}
    </div>
  )
}
