"use client"

import { useMemo, useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { Inbox, Loader2 } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { ErrorState } from "@/components/ui/error-state"
import { Segmented } from "@/components/fb/segmented"
import {
  ConversationItem, InboxEmpty, InboxFrame, InboxListToolbar, SideSection, inboxTimeLabel, useMinuteNow,
} from "@/components/inbox/inbox-ui"
import { useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { isChannelOff } from "@/lib/channel-off"
import { cn } from "@/lib/utils"
import { facebookInboxKey, fetchFacebookInbox, type FacebookInboxFilter, type Interaction } from "@/lib/inbox-queries"
import { useFacebookConversations, useFacebookMessages, type FacebookConversation } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { FacebookCustomerSide, FacebookThread } from "@/app/(dashboard)/settings/_components/integrations/facebook-inbox"
import { CommentCustomerSide, CommentThread } from "./comment-thread"
import { listSignal } from "./reply-window"

export type FbInboxType = FacebookInboxFilter["type"]

/**
 * Trạng thái Hộp thư do màn ngoài giữ (màn `/inbox` ghi hết lên URL). Hội thoại Messenger mở theo id số (`?hoi_thoai=`,
 * link thông báo cũ), bình luận mở theo khoá dòng (`?tt=`).
 */
export interface FbInboxControl {
  type: FbInboxType
  onType: (t: FbInboxType) => void
  unanswered: boolean
  onUnanswered: (on: boolean) => void
  /** Chữ trong ô tìm (gõ mượt). */
  q: string
  onQ: (q: string) => void
  /** Chữ tìm đã chờ gõ xong (gửi máy chủ); không truyền ⇒ dùng `q`. */
  search?: string
  openConversation: number | null
  openComment: string | null
  onOpenConversation: (id: number | null) => void
  onOpenComment: (key: string | null) => void
}

function useLocalControl(): FbInboxControl {
  const [type, onType] = useState<FbInboxType>("")
  const [unanswered, onUnanswered] = useState(false)
  const [q, onQ] = useState("")
  const [open, setOpen] = useState<{ conv: number | null; comment: string | null }>({ conv: null, comment: null })
  return {
    type, onType, unanswered, onUnanswered, q, onQ,
    openConversation: open.conv,
    openComment: open.comment,
    onOpenConversation: (id) => setOpen({ conv: id, comment: null }),
    onOpenComment: (key) => setOpen({ conv: null, comment: key }),
  }
}

/** Khoá bình luận mở thẳng từ link (`fb-comment:<id>`) mà dòng chưa tải ⇒ dựng dòng tối thiểu để vẫn mở được. */
export function commentFromKey(key: string): Interaction | null {
  const m = /^fb-comment:(\d{1,18})$/.exec(key)
  if (!m) return null
  return {
    key, channel: "facebook", type: "comment", page_id: null, channel_name: "", at: "", customer_name: null, contact_id: null,
    text: null, post_url: null, rule_name: null, auto_result: null, hidden: false, status: "unanswered", ref: { comment_id: m[1] },
  }
}

const TYPE_OPTIONS = [
  { value: "" as const, label: "Tất cả" },
  { value: "message" as const, label: "Tin nhắn" },
  { value: "comment" as const, label: "Bình luận" },
]

/**
 * Hộp thư chỉ Facebook (thiết kế «Tương tác Facebook» — Hộp thư gọn): MỘT danh sách tin Messenger + bình luận của Fanpage
 * đang chọn ở thanh bên, lọc Tất cả / Tin nhắn / Bình luận + «Chưa trả lời». Bấm tin nhắn mở hội thoại Messenger (trả lời
 * trong 24 giờ, 24 giờ–7 ngày trả lời tay, quá 7 ngày khoá); bấm bình luận mở bình luận để trả lời công khai / nhắn riêng.
 * Hồ sơ khách ở cột phải. Không API mới: `/interactions` (lọc Page ở máy chủ) + các API hộp thư Messenger sẵn có.
 */
export function FacebookHopThu({ control, className }: { control?: FbInboxControl; className?: string }) {
  const local = useLocalControl()
  const ctl = control ?? local
  const now = useMinuteNow()
  const fanpage = useCurrentFanpage()
  const pageId = fanpage.current?.page_id ?? null
  const search = ctl.search ?? ctl.q
  const filter: FacebookInboxFilter = { pageId, type: ctl.type, unanswered: ctl.unanswered, q: search }
  const list = useInfiniteQuery({
    queryKey: facebookInboxKey(filter),
    queryFn: ({ pageParam }) => fetchFacebookInbox(filter, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_before ?? undefined,
    // Chờ biết Page đang chọn (nếu người dùng được xem danh sách Page) để không tải nhầm hội thoại mọi Page rồi nháy.
    enabled: !fanpage.isLoading,
    staleTime: 15_000,
    refetchInterval: 30_000,
  })
  // Hội thoại Messenger (đã có sẵn): số tin chưa đọc + mốc tin khách để nhắc «còn … trong 24 giờ» ở danh sách.
  const convs = useFacebookConversations(true)
  const convById = useMemo(() => new Map((convs.data ?? []).map((c) => [c.id, c] as const)), [convs.data])
  const rows = useMemo(() => {
    const seen = new Set<string>()
    return (list.data?.pages ?? []).flatMap((p) => p.data).filter((r) => r.channel === "facebook" && !seen.has(r.key) && seen.add(r.key))
  }, [list.data])

  // Dòng bình luận vừa bấm: giữ để khung giữa không biến mất khi danh sách tải lại / lọc mà dòng không còn khớp.
  const [picked, setPicked] = useState<Interaction | null>(null)
  const openComment = ctl.openComment
    ? rows.find((r) => r.key === ctl.openComment) ?? (picked?.key === ctl.openComment ? picked : commentFromKey(ctl.openComment))
    : null
  const openConvId = openComment ? null : ctl.openConversation
  // Hội thoại mở từ link có thể không nằm trong danh sách (Page khác / cũ) ⇒ lấy từ chính truy vấn tin nhắn của khung chat.
  const opened = useFacebookMessages(openConvId)
  const selectedConv: FacebookConversation | null =
    openConvId === null ? null : convById.get(openConvId) ?? (opened.data?.conversation.id === openConvId ? opened.data.conversation : null)

  const fbOff = convs.isError && isChannelOff(convs.error)
  const noPages = fanpage.enabled && !fanpage.isLoading && fanpage.pages.length === 0
  const filtered = ctl.type !== "" || ctl.unanswered || search.trim() !== ""
  // Chờ biết Page đang chọn: truy vấn đang tắt cũng là «đang tải», không nháy trạng thái trống.
  const loading = fanpage.isLoading || list.isPending

  const pick = (r: Interaction) => {
    if (r.type === "message" && r.ref.conversation_id) ctl.onOpenConversation(r.ref.conversation_id)
    else { setPicked(r); ctl.onOpenComment(r.key) }
  }
  const back = () => (openComment ? ctl.onOpenComment(null) : ctl.onOpenConversation(null))

  const listPane = (
    <>
      <InboxListToolbar q={ctl.q} onQ={ctl.onQ} />
      <div className="flex flex-wrap items-center gap-2 border-b border-ax-line px-3 pb-3" role="group" aria-label="Lọc hội thoại">
        <Segmented value={ctl.type} options={TYPE_OPTIONS} onChange={ctl.onType} label="Loại" />
        <button
          type="button"
          aria-pressed={ctl.unanswered}
          onClick={() => ctl.onUnanswered(!ctl.unanswered)}
          data-testid="inbox-awaiting"
          className={cn(
            "h-9 cursor-pointer rounded-full border px-3 text-[13px] font-semibold outline-none transition-colors duration-150 focus-visible:shadow-[var(--ax-focus-ring)] max-sm:h-11",
            ctl.unanswered ? "border-ax-primary bg-ax-primary-soft text-ax-primary-ink" : "border-ax-btn-border bg-ax-surface text-ax-ink-2 hover:bg-ax-hover",
          )}
        >
          Chưa trả lời
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="fb-inbox-list">
        {loading && <div className="flex justify-center py-6"><Loader2 className="size-4 animate-spin" aria-label="Đang tải" /></div>}
        {!loading && list.isError && rows.length === 0 && !fbOff && (
          <ErrorState compact className="px-2 py-4" title="Không tải được hộp thư" error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        )}
        {!loading && (!list.isError || fbOff) && rows.length === 0 && (
          noPages && !fbOff ? (
            <InboxEmpty icon={<Inbox aria-hidden />} title="Chưa nối Fanpage nào">
              Nối Fanpage để tin nhắn Messenger và bình luận của khách về đây.{" "}
              <Link href="/connections?muc=facebook" className={cn(buttonVariants({ variant: "ax-secondary", size: "ax" }), "mt-3")}>Kết nối Fanpage</Link>
            </InboxEmpty>
          ) : (
            <InboxEmpty icon={<Inbox aria-hidden />}>
              {fbOff
                ? "Kênh Fanpage Facebook chưa bật cho tổ chức. Khi quản trị bật và kết nối Fanpage, hội thoại sẽ hiện ở đây."
                : ctl.unanswered && !search.trim()
                  ? "Không còn hội thoại nào chờ trả lời."
                  : filtered
                    ? "Không có hội thoại nào khớp."
                    : "Chưa có tin nhắn hay bình luận nào. Khi khách nhắn tin hoặc bình luận trên Fanpage, hội thoại sẽ hiện ở đây."}
            </InboxEmpty>
          )
        )}
        <ul>
          {rows.map((r) => {
            const conv = r.type === "message" && r.ref.conversation_id ? convById.get(r.ref.conversation_id) : undefined
            const signal = conv ? listSignal(conv, now) : null
            const name = r.customer_name || (conv?.customer_name ?? "Khách")
            const preview = r.type === "comment" ? `Bình luận: ${r.text || "[không có chữ]"}` : r.text || "—"
            const active = r.type === "comment" ? openComment?.key === r.key : openConvId !== null && openConvId === r.ref.conversation_id
            return (
              <li key={r.key}>
                <ConversationItem
                  name={name}
                  preview={preview}
                  time={inboxTimeLabel(r.at)}
                  unread={conv?.unread_count ?? 0}
                  active={active}
                  channel="facebook"
                  meta={signal ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--ax-warn)]">
                      <span aria-hidden className="size-1.5 rounded-full bg-current" />{signal}
                    </span>
                  ) : null}
                  onClick={() => pick(r)}
                />
              </li>
            )
          })}
        </ul>
        {list.hasNextPage && (
          <Button variant="ax-secondary" size="ax" className="m-3 w-[calc(100%-1.5rem)]" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            Xem thêm hội thoại cũ
          </Button>
        )}
      </div>
    </>
  )

  return (
    <InboxFrame
      threadOpen={openComment !== null || openConvId !== null}
      className={className}
      list={listPane}
      thread={
        openComment ? (
          <CommentThread key={openComment.key} i={openComment} onBack={back} onOpenConversation={(id) => ctl.onOpenConversation(id)} />
        ) : openConvId !== null ? (
          <FacebookThread key={openConvId} id={openConvId} onBack={back} currentPageId={pageId} />
        ) : (
          <InboxEmpty icon={<Inbox aria-hidden />} title="Chưa mở hội thoại">Chọn một hội thoại bên trái để xem tin và trả lời khách.</InboxEmpty>
        )
      }
      side={
        openComment ? (
          <CommentCustomerSide i={openComment} />
        ) : selectedConv ? (
          <FacebookCustomerSide c={selectedConv} currentPageId={pageId} />
        ) : (
          <SideSection title="Khách hàng"><p className="text-sm text-ax-ink-2">Chọn một hội thoại để xem thông tin khách.</p></SideSection>
        )
      }
    />
  )
}
