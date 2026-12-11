"use client"

import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ExternalLink, EyeOff, MessageSquareReply, MessageSquare } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/ui/error-state"
import { ReplyBox } from "@/app/(dashboard)/settings/_components/integrations/facebook-comments"
import { CustomerProfile, ProfileSheet } from "@/components/inbox/customer-profile"
import { SideSection, ThreadHeader } from "@/components/inbox/inbox-ui"
import apiClient from "@/lib/api-client"
import { formatDateTimeVn } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Interaction } from "@/lib/inbox-queries"

/** Khớp `GET /interactions/comments/:id/thread`. */
interface CommentThreadData {
  /** Người bình luận + bài (có cả khi mở thẳng từ link mà chưa có dòng danh sách). */
  author?: { name: string | null; contact_id: number | null; post_url: string | null }
  comments: { id: string; message: string | null; at: string; status: string; hidden: boolean; can_private_reply: boolean; actions: Record<string, unknown> }[]
  conversation: { id: number; customer_name: string | null } | null
  messages: { id: string; direction: "in" | "out"; text: string | null; at: string }[]
}

/** Chuỗi bình luận (cùng khoá cho khung giữa và cột hồ sơ — một lần gọi). */
function useCommentThread(i: Interaction) {
  return useQuery<CommentThreadData>({
    queryKey: ["interactions", "thread", i.ref.comment_id],
    queryFn: async () => (await apiClient.get<CommentThreadData>(`/interactions/comments/${i.ref.comment_id}/thread`)).data,
    enabled: !!i.ref.comment_id,
  })
}

/** Tên / hồ sơ / bài: lấy từ dòng danh sách, thiếu (mở từ link, F5) thì từ phản hồi chuỗi bình luận. */
function commentMeta(i: Interaction, data: CommentThreadData | undefined) {
  return {
    name: i.customer_name || data?.author?.name || null,
    contactId: i.contact_id ?? data?.author?.contact_id ?? null,
    postUrl: i.post_url ?? data?.author?.post_url ?? null,
  }
}

/**
 * Khung giữa của một BÌNH LUẬN trong Hộp thư: các bình luận của khách dưới bài, kết quả luật tự động, trả lời công khai /
 * nhắn riêng ngay tại chỗ (`ReplyBox` sẵn có), và tin nhắn riêng đã có (nút sang hội thoại Messenger).
 */
export function CommentThread({ i, onBack, onOpenConversation }: { i: Interaction; onBack: () => void; onOpenConversation: (conversationId: number) => void }) {
  const qc = useQueryClient()
  const [sheet, setSheet] = useState(false)
  const thread = useCommentThread(i)
  const meta = commentMeta(i, thread.data)
  const name = meta.name ?? (thread.isLoading ? "Đang tải..." : "Khách")
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["interactions"] }) }

  return (
    <>
      <ThreadHeader name={name} sub="Bình luận" channel="facebook" onBack={onBack} onOpenProfile={meta.contactId ? () => setSheet(true) : undefined} />
      {meta.contactId ? (
        <ProfileSheet open={sheet} onOpenChange={setSheet}>
          <CustomerProfile contactId={meta.contactId} fallbackName={name} channelLabel="Bình luận Facebook" variant="sheet" />
        </ProfileSheet>
      ) : null}
      <div data-inbox-part="thread" className="min-h-0 flex-1 overflow-y-auto bg-ax-surface px-3 py-4 max-lg:bg-transparent sm:px-4 lg:p-4" data-testid="comment-thread">
        <p className="ibx-post-note mb-3 flex flex-wrap items-center justify-center gap-x-1.5 text-center text-[12px] text-ax-ink-3">
          <MessageSquareReply className="size-3.5" aria-hidden />
          Bình luận dưới bài đăng của Fanpage
          {meta.postUrl && (
            <a href={meta.postUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-ax-primary-ink underline">
              Xem bài<ExternalLink className="size-3" aria-hidden />
            </a>
          )}
        </p>
        {thread.isLoading ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : thread.isError && !thread.data ? (
          <ErrorState compact title="Không tải được bình luận" error={thread.error} onRetry={() => void thread.refetch()} retrying={thread.isFetching} />
        ) : (
          <div className="flex flex-col gap-3">
            {(thread.data?.comments ?? []).map((c) => (
              <div key={c.id} data-inbox-dir="in" data-inbox-run="start" className="flex flex-col items-start gap-1.5">
                <div data-inbox-part="bubble" className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl bg-ax-sunken px-3.5 py-2.5 text-base leading-[1.45] text-ax-ink lg:max-w-[72%] lg:rounded-[14px] lg:text-[15px]">
                  {c.message || "[không có chữ]"}
                </div>
                <p data-inbox-part="meta" className="flex items-center gap-1 px-1 text-[12px] text-ax-ink-3">
                  {formatDateTimeVn(c.at)}
                  {c.hidden && <><EyeOff className="size-3" aria-hidden />đã ẩn vì có số điện thoại</>}
                </p>
                {c.id === i.ref.comment_id && i.auto_result && <p className="ibx-auto-note px-1 text-[12px] text-ax-ink-2">{i.auto_result}</p>}
                <ReplyBox c={{ id: c.id, can_private_reply: c.can_private_reply }} onSent={refresh} />
              </div>
            ))}
            {thread.data?.conversation && (
              <div className="ibx-private mt-2 flex flex-col gap-2 border-t border-ax-divider pt-3">
                <p className="text-[12px] font-semibold text-ax-ink-3">Tin nhắn riêng</p>
                <ul className="flex flex-col gap-1.5">
                  {thread.data.messages.map((m) => (
                    <li key={m.id} data-inbox-part="bubble" data-inbox-dir={m.direction} className={cn("max-w-[85%] rounded-2xl px-3 py-1.5 text-sm", m.direction === "in" ? "bg-ax-sunken text-ax-ink" : "ml-auto bg-ax-primary text-white")}>{m.text || "[tệp]"}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => onOpenConversation(thread.data!.conversation!.id)}
                  className="inline-flex items-center gap-1 self-start text-sm font-medium text-ax-primary-ink underline max-sm:min-h-11"
                >
                  <MessageSquare className="size-4" aria-hidden />Nhắn tiếp trong Messenger
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}

/** Cột phải của một bình luận: hồ sơ khách đã ghép (sửa tại chỗ), chưa ghép thì nói rõ. */
export function CommentCustomerSide({ i }: { i: Interaction }) {
  const thread = useCommentThread(i)
  const meta = commentMeta(i, thread.data)
  if (meta.contactId) return <CustomerProfile contactId={meta.contactId} fallbackName={meta.name ?? "Khách"} channelLabel="Bình luận Facebook" />
  // Mở từ link: chưa biết người bình luận đã ghép hồ sơ chưa ⇒ chờ, không khẳng định «chưa ghép».
  if (!thread.data) {
    return (
      <SideSection title="Khách hàng">
        <p className="text-sm text-ax-ink-2">{thread.isError ? "Chưa tải được thông tin người bình luận." : "Đang tải..."}</p>
      </SideSection>
    )
  }
  return (
    <SideSection title="Khách hàng">
      <p className="text-sm text-ax-ink-2">Người bình luận này chưa được ghép với hồ sơ khách nào.</p>
    </SideSection>
  )
}
