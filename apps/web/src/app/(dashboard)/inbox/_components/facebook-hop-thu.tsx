"use client"

import { useMemo, useState } from "react"
import dynamic from "next/dynamic"
import { useInfiniteQuery } from "@tanstack/react-query"
import { FilterX, Link2, Search } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { ErrorState } from "@/components/ui/error-state"
import { InboxFrame, InboxListToolbar, inboxTimeLabel, useMinuteNow } from "@/components/inbox/inbox-ui"
import { useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { isChannelOff } from "@/lib/channel-off"
import { cn } from "@/lib/utils"
import { Skeleton } from "@/components/ui/skeleton"
import { facebookInboxKey, fetchFacebookInbox, type FacebookInboxFilter, type Interaction } from "@/lib/inbox-queries"
import { useFacebookMessages, type FacebookConversation } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { FacebookCustomerSide, FacebookThread } from "@/app/(dashboard)/settings/_components/integrations/facebook-inbox"
import { listSignal } from "./reply-window"
import {
  IbxEmpty, IbxGroupHead, IbxIdle, IbxListSkeleton, IbxRow, IbxSideIdle, IbxTypeTabs, groupByDay, inboxPulse, waitInfo,
} from "./ibx-parts"

/** Chuỗi bình luận chỉ tải khi mở một bình luận. */
const LoadingPane = () => <Skeleton className="m-4 h-64 rounded-[var(--radius)]" />
const CommentThread = dynamic(() => import("./comment-thread").then((m) => ({ default: m.CommentThread })), { loading: LoadingPane })
const CommentCustomerSide = dynamic(() => import("./comment-thread").then((m) => ({ default: m.CommentCustomerSide })), { loading: LoadingPane })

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
  /** Bỏ mọi bộ lọc + ô tìm trong MỘT lần (màn `/inbox` ghi URL một lần, tránh ba lần ghi đè nhau). Không có ⇒ gọi từng cái. */
  onClearFilters?: () => void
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
    openConvId !== null && opened.data?.conversation.id === openConvId ? opened.data.conversation : null

  // Kênh Fanpage tắt (máy chủ trả 403 cho danh sách Page) = trạng thái trống, không phải lỗi.
  const fbOff = fanpage.isError && isChannelOff(fanpage.error)
  // «Chưa nối Fanpage nào» chỉ khi danh sách Page tải XONG và rỗng (lỗi mạng không phải là chưa nối).
  const noPages = fanpage.isSuccess && fanpage.pages.length === 0
  const filtered = ctl.type !== "" || ctl.unanswered || search.trim() !== ""
  // Chờ biết Page đang chọn: truy vấn đang tắt cũng là «đang tải», không nháy trạng thái trống.
  const loading = fanpage.isLoading || list.isPending

  const pick = (r: Interaction) => {
    if (r.type === "message" && r.ref.conversation_id) ctl.onOpenConversation(r.ref.conversation_id)
    else { setPicked(r); ctl.onOpenComment(r.key) }
  }
  const back = () => (openComment ? ctl.onOpenComment(null) : ctl.onOpenConversation(null))

  // ---- Số hiển thị: chỉ suy ra từ các dòng ĐÃ TẢI (còn trang sau thì thêm «+»), không hỏi máy chủ thêm gì. ----
  const more = !!list.hasNextPage
  const plus = more ? "+" : ""
  const nMsg = rows.filter((r) => r.type === "message").length
  const typeCounts: Partial<Record<FbInboxType, string>> = loading
    ? {}
    : ctl.type === ""
      ? { "": `${rows.length}${plus}`, message: nMsg ? `${nMsg}${plus}` : "0", comment: rows.length - nMsg ? `${rows.length - nMsg}${plus}` : "0" }
      : { [ctl.type]: `${rows.length}${plus}` }
  const nWaiting = ctl.unanswered ? rows.length : rows.filter((r) => r.status === "unanswered").length
  const signalOf = (r: Interaction) => (r.type === "message" ? listSignal(r, now) : null)
  const pulse = loading || rows.length === 0 ? null : inboxPulse(rows, now, (r) => signalOf(r) !== null, more)
  // Khách chờ lâu nhất trong danh sách đang tải (dòng «chưa trả lời» có mốc chờ cũ nhất).
  const oldest = rows.reduce<{ r: Interaction; ms: number } | null>((best, r) => {
    const w = waitInfo(r, now)
    return w && (!best || w.ms > best.ms) ? { r, ms: w.ms } : best
  }, null)
  const clearFilters = ctl.onClearFilters ?? (() => { ctl.onType(""); ctl.onUnanswered(false); ctl.onQ("") })

  const listPane = (
    <>
      <div className="ibx-listhead">
        <span className="ibx-listhead-title">Hội thoại</span>
        {!loading && rows.length > 0 ? <span className="ibx-listhead-count">{rows.length}{plus}</span> : null}
        <span className="ibx-live" data-busy={list.isFetching ? "" : undefined} title="Danh sách tự cập nhật mỗi 30 giây">
          <span className="ibx-live-dot" aria-hidden />
          {list.isFetching ? "Đang cập nhật" : "Tự cập nhật"}
        </span>
      </div>
      <InboxListToolbar q={ctl.q} onQ={ctl.onQ} />
      <div className="ibx-filters" role="group" aria-label="Lọc hội thoại">
        <IbxTypeTabs value={ctl.type} options={TYPE_OPTIONS} counts={typeCounts} onChange={ctl.onType} />
        <button
          type="button"
          aria-pressed={ctl.unanswered}
          onClick={() => ctl.onUnanswered(!ctl.unanswered)}
          data-testid="inbox-awaiting"
          className="ibx-await"
        >
          <span className="ibx-await-dot" aria-hidden />
          Chưa trả lời
          {!loading && nWaiting > 0 ? <span className="ibx-await-count">{nWaiting}{plus}</span> : null}
        </button>
      </div>
      <div className="ibx-list min-h-0 flex-1 overflow-y-auto" data-testid="fb-inbox-list">
        {loading && <IbxListSkeleton />}
        {!loading && list.isError && rows.length === 0 && !fbOff && (
          <ErrorState compact className="px-2 py-4" title="Không tải được hộp thư" error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
        )}
        {!loading && (!list.isError || fbOff) && rows.length === 0 && (
          noPages && !fbOff ? (
            <IbxEmpty
              title="Chưa nối Fanpage nào"
              action={(
                <Link href="/connections?muc=facebook" className={cn(buttonVariants({ variant: "ax-secondary", size: "ax" }), "gap-1.5")}>
                  <Link2 className="size-4" aria-hidden />Kết nối Fanpage
                </Link>
              )}
            >
              Nối Fanpage để tin nhắn Messenger và bình luận của khách về đây.
            </IbxEmpty>
          ) : (
            <IbxEmpty
              tone={fbOff ? "muted" : "primary"}
              title={fbOff ? undefined : ctl.unanswered && !search.trim() ? "Đã trả lời hết" : filtered ? "Không có kết quả" : "Hộp thư đang trống"}
              action={!fbOff && filtered ? (
                <Button variant="ax-secondary" size="ax" className="gap-1.5" onClick={clearFilters}>
                  {search.trim() ? <Search className="size-4" aria-hidden /> : <FilterX className="size-4" aria-hidden />}Bỏ lọc
                </Button>
              ) : undefined}
            >
              {fbOff
                ? "Kênh Fanpage Facebook chưa bật cho tổ chức. Khi quản trị bật và kết nối Fanpage, hội thoại sẽ hiện ở đây."
                : ctl.unanswered && !search.trim()
                  ? "Không còn hội thoại nào chờ trả lời."
                  : filtered
                    ? "Không có hội thoại nào khớp."
                    : "Chưa có tin nhắn hay bình luận nào. Khi khách nhắn tin hoặc bình luận trên Fanpage, hội thoại sẽ hiện ở đây."}
            </IbxEmpty>
          )
        )}
        {!loading && groupByDay(rows).map(({ group, rows: part }) => (
          <section key={group} className="ibx-group">
            <IbxGroupHead group={group} count={part.length} />
            <ul>
              {part.map((r) => {
                const name = r.customer_name || "Khách"
                const preview = r.type === "comment" ? `Bình luận: ${r.text || "[không có chữ]"}` : r.text || "—"
                const active = r.type === "comment" ? openComment?.key === r.key : openConvId !== null && openConvId === r.ref.conversation_id
                return (
                  <li key={r.key}>
                    <IbxRow r={r} name={name} preview={preview} time={inboxTimeLabel(r.at)} active={active} now={now} signal={signalOf(r)} onClick={() => pick(r)} />
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
        {list.hasNextPage && (
          <Button variant="ax-secondary" size="ax" className="ibx-more m-3 w-[calc(100%-1.5rem)]" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            Xem thêm hội thoại cũ
          </Button>
        )}
      </div>
    </>
  )

  return (
    <InboxFrame
      threadOpen={openComment !== null || openConvId !== null}
      className={cn("ibx-frame", className)}
      list={listPane}
      thread={
        openComment ? (
          <CommentThread key={openComment.key} i={openComment} onBack={back} onOpenConversation={(id) => ctl.onOpenConversation(id)} />
        ) : openConvId !== null ? (
          <FacebookThread key={openConvId} id={openConvId} onBack={back} currentPageId={pageId} />
        ) : (
          <IbxIdle pulse={pulse} onOpenOldest={oldest ? () => pick(oldest.r) : undefined} />
        )
      }
      side={
        openComment ? (
          <CommentCustomerSide i={openComment} />
        ) : selectedConv ? (
          <FacebookCustomerSide c={selectedConv} currentPageId={pageId} />
        ) : (
          <IbxSideIdle />
        )
      }
    />
  )
}
