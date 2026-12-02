"use client"

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Clock, Lock } from "lucide-react"
import { toast } from "sonner"
import { formatDateTimeVn } from "@/lib/format"
import { Composer, MessageThread, SideSection, ThreadHeader, useMinuteNow, type InboxMessage } from "@/components/inbox/inbox-ui"
import { cn } from "@/lib/utils"
import { replyWindowNote, type ReplyWindowNote } from "@/app/(dashboard)/inbox/_components/reply-window"
import { messengerReplyLabel, useFacebookMessages, useFacebookReply, type FacebookConversation } from "./use-facebook"
import { apiErrorMessage } from "./webhook-types"
import { CustomerProfile, ProfileChips, ProfileSheet, threadMobileSub, useLinkedContact } from "@/components/inbox/customer-profile"
import { usePermissions } from "@/lib/rbac"

/** Hội thoại không thuộc Fanpage đang chọn (hoặc chưa biết Page đang chọn) ⇒ phải ghi tên Page để biết đang nói bằng Page nào. */
const otherPage = (c: Pick<FacebookConversation, "page_id">, currentPageId?: string | null) => !currentPageId || c.page_id !== currentPageId
const messengerSub = (c: FacebookConversation, currentPageId?: string | null) =>
  otherPage(c, currentPageId) && c.page_name ? `Messenger · ${c.page_name}` : "Messenger"

/** Tên hiển thị của khách Messenger (chưa có tên ⇒ 6 số cuối PSID). */
export const facebookCustomerName = (c: FacebookConversation) => c.customer_name || `Khách ${c.psid.slice(-6)}`

/**
 * Luật 24 giờ trên ô soạn (thiết kế «Tương tác Facebook»): trong 24 giờ hiện đồng hồ còn bao lâu; 24 giờ–7 ngày ghi rõ
 * trả lời tay (máy chủ tự gửi kèm thẻ trả lời của nhân viên); quá 7 ngày khoá ô soạn kèm lý do (khối riêng, không ở đây).
 */
function ReplyWindowLine({ note }: { note: ReplyWindowNote }) {
  return (
    <div className="mb-2 flex flex-col gap-0.5 lg:mb-0" data-testid="reply-window" data-state={note.state}>
      <span title={note.hint} className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium tabular-nums", note.warn ? "text-[var(--ax-warn)]" : "text-ax-ink-3")}>
        <Clock className="size-3.5" aria-hidden />
        {note.text}
      </span>
      {note.state === "human_agent" && <span className="text-xs text-[var(--ax-warn)]">{note.hint}</span>}
    </div>
  )
}

/** Luồng tin + ô trả lời của một hội thoại Messenger (màn Hộp thư `/inbox`). */
export function FacebookThread({ id, onBack, currentPageId }: {
  id: number
  onBack: () => void
  /** Fanpage đang chọn ở thanh bên: hội thoại cùng Page thì không ghi tên Page; khác Page / chưa chọn được ⇒ ghi rõ. */
  currentPageId?: string | null
}) {
  const qc = useQueryClient()
  const q = useFacebookMessages(id)
  const reply = useFacebookReply(id)
  const [text, setText] = useState("")
  const [sheet, setSheet] = useState(false)
  const conv = q.data?.conversation
  const now = useMinuteNow()
  const note = conv ? replyWindowNote(conv, now) : null
  const name = conv ? facebookCustomerName(conv) : "Đang tải..."
  const { can } = usePermissions()
  const contactId = conv?.contact_id ?? null
  const contact = useLinkedContact(contactId, can("contacts.view"))
  const c = contact.data && typeof contact.data === "object" ? contact.data : null
  const items: InboxMessage[] = (q.data?.messages ?? []).map((m) => ({
    id: m.id,
    direction: m.direction,
    text: m.text ?? "",
    at: m.sent_at,
    who: m.direction === "in" ? name : undefined,
  }))

  function send() {
    const t = text.trim()
    if (!t) return
    reply.mutate(t, {
      onSuccess: () => {
        setText("")
        // Danh sách Hộp thư (bình luận + tin nhắn) nằm dưới khoá `interactions`: làm mới ngay để «Chưa trả lời» bỏ hội thoại vừa trả lời.
        void qc.invalidateQueries({ queryKey: ["interactions"] })
      },
      onError: (e) => toast.error(apiErrorMessage(e, "Không gửi được tin nhắn")) })
  }

  return (
    <>
      <ThreadHeader
        name={name}
        sub={conv ? messengerSub(conv, currentPageId) : ""}
        mobileSub={conv ? threadMobileSub("Messenger", c) : undefined}
        channel="facebook"
        onBack={onBack}
        onOpenProfile={conv ? () => setSheet(true) : undefined}
        chips={conv ? <ProfileChips contact={c} phone={c?.phone} onOpen={() => setSheet(true)} /> : undefined}
      />
      {conv ? (
        <ProfileSheet open={sheet} onOpenChange={setSheet}>
          <CustomerProfile contactId={contactId} fallbackName={name} channelLabel="Messenger" variant="sheet" />
          <MessengerInfo c={conv} currentPageId={currentPageId} />
        </ProfileSheet>
      ) : null}
      <MessageThread messages={items} loading={q.isLoading} error={q.isError} />
      {note?.state === "closed" ? (
        <div className="flex items-start gap-2 border-t border-ax-line bg-ax-surface px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]" data-testid="reply-locked">
          <Lock className="mt-0.5 size-4 shrink-0 text-[var(--ax-warn)]" aria-hidden />
          <p className="text-sm text-[var(--ax-warn)]">{note.hint}</p>
        </div>
      ) : (
        <Composer
          notice={note ? <ReplyWindowLine note={note} /> : undefined}
          value={text}
          onChange={setText}
          onSend={send}
          pending={reply.isPending}
          placeholder="Soạn trả lời"
          ariaLabel="Nội dung trả lời"
          maxLength={2000}
        />
      )}
    </>
  )
}

/**
 * Cột phải của một hội thoại Messenger: hồ sơ khách SỬA TẠI CHỖ như Zalo OA (cùng `CustomerProfile`, cùng API
 * GET/PATCH /contacts/:id, quyền `contacts.view` / `contacts.update` + phạm vi xem khách do máy chủ kiểm) + thông tin hội thoại.
 */
export function FacebookCustomerSide({ c, currentPageId }: { c: FacebookConversation; currentPageId?: string | null }) {
  return (
    <>
      <CustomerProfile contactId={c.contact_id ?? null} fallbackName={facebookCustomerName(c)} channelLabel="Messenger" />
      <MessengerInfo c={c} currentPageId={currentPageId} />
    </>
  )
}

/**
 * Thông tin hội thoại Messenger (tin khách gần nhất, cửa sổ trả lời) — dưới hồ sơ ở cột phải và trong khay. Tên Fanpage chỉ
 * ghi khi hội thoại KHÔNG thuộc Fanpage đang chọn ở thanh bên (mở từ thông báo, đổi Page khi đang mở, người không chọn Page).
 */
function MessengerInfo({ c, currentPageId }: { c: FacebookConversation; currentPageId?: string | null }) {
  return (
    <SideSection
      title="Hội thoại Messenger"
      rows={[
        ...(otherPage(c, currentPageId) ? [{ label: "Fanpage", value: c.page_name }] : []),
        { label: "Tin khách gần nhất", value: c.last_inbound_at ? formatDateTimeVn(c.last_inbound_at) : "—" },
        { label: "Trả lời", value: messengerReplyLabel(c) },
      ]}
    />
  )
}
