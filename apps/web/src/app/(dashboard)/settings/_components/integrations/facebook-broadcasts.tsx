"use client"

import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { useEffect, useState } from "react"
import { Ban, CalendarClock, Loader2, Megaphone, Pencil, Send, Trash2, Users } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { PhoneFrame } from "@/components/fb/phone-frame"
import { Segmented } from "@/components/fb/segmented"
import { useScreenAgent, type ScreenAgentDef } from "@/components/fb/screen-agent"
import { useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { OptionSelect } from "./option-select"
import {
  useBroadcastMutations,
  useBroadcastRecipients,
  useBroadcasts,
  useChatLinks,
  type Broadcast,
  type BroadcastAudience,
  type BroadcastPreview,
  type BroadcastRecipientStatus,
  type BroadcastStatus,
  type FacebookPageView,
} from "./use-facebook"
import { apiErrorMessage, type SimpleOption } from "./webhook-types"

export const BROADCAST_STATUS: Record<BroadcastStatus, string> = { draft: "Nháp", scheduled: "Chờ gửi", sending: "Đang gửi", done: "Đã xong", cancelled: "Đã huỷ" }
const RECIPIENT_STATUS: Record<BroadcastRecipientStatus, string> = { queued: "Chờ gửi", sending: "Đang gửi", sent: "Đã gửi", failed: "Lỗi", skipped: "Bỏ qua" }
const MAX_TEXT = 2000
/** Hẹn tối đa 7 ngày — khớp máy chủ. */
const MAX_AHEAD_MS = 7 * 86_400_000

function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Lỗi giờ hẹn (null = hợp lệ). */
export function broadcastScheduleError(value: string, now = Date.now()): string | null {
  if (!value) return "Chọn ngày giờ gửi."
  const t = new Date(value).getTime()
  if (Number.isNaN(t)) return "Ngày giờ không hợp lệ."
  if (t <= now + 60_000) return "Giờ hẹn phải sau bây giờ ít nhất 1 phút."
  if (t - now > MAX_AHEAD_MS) return "Chỉ hẹn trước tối đa 7 ngày."
  return null
}

const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

function PickList({ label, options, value, onChange, empty }: { label: string; options: SimpleOption[]; value: number[]; onChange: (v: number[]) => void; empty: string }) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{label}</legend>
      {options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
          {options.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm max-sm:min-h-11">
              <Checkbox checked={value.includes(o.id)} onCheckedChange={() => onChange(toggle(value, o.id))} aria-label={`${label}: ${o.label}`} />
              {o.label}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  )
}

/** Chữ tin khách mẫu thấy trong khung xem trước: `{ten}` thay bằng tên một khách sẽ nhận (máy chủ trả), chưa có thì «bạn». */
export function broadcastPreviewText(text: string, sampleName: string | null | undefined): string {
  return text.replace(/\{ten\}/gi, sampleName?.trim() || "bạn")
}

/** Dòng «ai nhận / ai không» trước khi gửi — số từ máy chủ (`/broadcasts/preview`), lý do là luật 24 giờ của Facebook. */
function ReachLine({ p, loading }: { p: BroadcastPreview | null; loading: boolean }) {
  if (loading && !p) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Đang đếm người nhận...</p>
  if (!p) return null
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm" data-testid="broadcast-preview" aria-live="polite">
      <Users className="mt-0.5 size-4 shrink-0 text-ax-primary-ink" aria-hidden />
      <div className="min-w-0">
        <p>
          <b>{p.eligible.toLocaleString("vi-VN")}</b> khách sẽ nhận
          {p.outside_window > 0 && <> · <b>{p.outside_window.toLocaleString("vi-VN")}</b> ngoài 24 giờ không gửi được</>}
        </p>
        {p.outside_window > 0 && (
          <p className="text-xs text-muted-foreground">Facebook chỉ cho Fanpage nhắn khách trong 24 giờ kể từ tin cuối của khách — Trinity tự bỏ qua những người này.</p>
        )}
      </div>
    </div>
  )
}

type When = "now" | "later"
const WHEN_OPTIONS = [{ value: "now", label: "Ngay" }, { value: "later", label: "Hẹn giờ" }] as const

/**
 * Ô soạn tin gửi nhóm (thiết kế «Phân khúc & gửi tin»): nội dung + bộ lọc người nhận bên trái, khung điện thoại xem trước bên
 * phải. Gửi theo Fanpage đang chọn (`page`); sửa nháp giữ Fanpage của chính nháp đó.
 */
function BroadcastComposer({
  page,
  sources,
  broadcast,
  onDone,
}: {
  page: FacebookPageView | null
  sources: SimpleOption[]
  broadcast: Broadcast | null
  onDone?: () => void
}) {
  const m = useBroadcastMutations()
  const links = useChatLinks(true)
  const pageId = broadcast?.page_id ?? page?.page_id ?? ""
  const pageName = page?.name ?? broadcast?.page_name ?? "Fanpage"
  const [name, setName] = useState(broadcast?.name ?? "")
  const [text, setText] = useState(broadcast?.text ?? "")
  const [sourceIds, setSourceIds] = useState<number[]>(broadcast?.audience.source_ids ?? [])
  const [linkIds, setLinkIds] = useState<number[]>(broadcast?.audience.chat_link_ids ?? [])
  const [when, setWhen] = useState<When>("now")
  const [scheduleAt, setScheduleAt] = useState("")
  const [preview, setPreview] = useState<BroadcastPreview | null>(null)
  const [confirm, setConfirm] = useState(false)
  const scheduleOn = when === "later"
  const pageLinks = (links.data ?? []).filter((l) => l.page_id === pageId)
  const audience: BroadcastAudience = { source_ids: sourceIds, chat_link_ids: linkIds }
  const audienceKey = JSON.stringify([pageId, sourceIds, linkIds])

  useEffect(() => {
    if (!pageId) return
    const t = setTimeout(() => m.preview.mutate({ page_id: pageId, audience }, { onSuccess: setPreview, onError: () => setPreview(null) }), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audienceKey])

  const problem = !name.trim() ? "Đặt tên cho lượt gửi." : !text.trim() ? "Nhập nội dung tin." : text.length > MAX_TEXT ? `Nội dung tối đa ${MAX_TEXT} ký tự.` : null
  const schedErr = scheduleOn ? broadcastScheduleError(scheduleAt) : null
  const pending = m.create.isPending || m.update.isPending || m.send.isPending
  const input = { name: name.trim(), page_id: pageId, text: text.trim(), audience }

  async function saveDraft(): Promise<Broadcast | null> {
    if (problem) {
      toast.error(problem)
      return null
    }
    try {
      return broadcast ? await m.update.mutateAsync({ id: broadcast.id, ...input }) : await m.create.mutateAsync(input)
    } catch (e) {
      toast.error(apiErrorMessage(e, "Không lưu được"))
      return null
    }
  }

  async function send() {
    const b = await saveDraft()
    if (!b) return
    try {
      await m.send.mutateAsync({ id: b.id, scheduled_at: scheduleOn ? new Date(scheduleAt).toISOString() : null })
      toast.success(scheduleOn ? "Đã hẹn giờ gửi" : "Đang gửi — xem tiến độ ở Lượt đã gửi")
      setConfirm(false)
      onDone?.()
    } catch (e) {
      toast.error(apiErrorMessage(e, "Không gửi được"))
    }
  }

  // Gửi ngay mà không ai trong 24 giờ ⇒ chặn (hẹn giờ vẫn được: danh sách chốt lúc tới giờ).
  const nobodyNow = !scheduleOn && preview?.eligible === 0
  const sample = preview?.sample[0] ?? null
  const sendLabel = scheduleOn ? "Hẹn gửi" : preview ? `Gửi ${preview.eligible.toLocaleString("vi-VN")} khách` : "Gửi ngay"

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-4">
        <ReachLine p={preview} loading={m.preview.isPending} />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`bc-name-${broadcast?.id ?? "new"}`}>Tên lượt gửi</Label>
          <Input id={`bc-name-${broadcast?.id ?? "new"}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Báo lịch khai giảng tháng 11" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`bc-text-${broadcast?.id ?? "new"}`}>Nội dung</Label>
          <Textarea id={`bc-text-${broadcast?.id ?? "new"}`} value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder="Chào {ten}, lớp mới khai giảng ngày..." />
          <p className="flex justify-between text-xs text-muted-foreground">
            <span>Chèn {"{ten}"} để gọi tên khách.</span>
            <span className={cn(text.length > MAX_TEXT && "text-destructive")}>{text.length}/{MAX_TEXT}</span>
          </p>
        </div>
        <PickList label="Chỉ khách thuộc nguồn" options={sources} value={sourceIds} onChange={setSourceIds} empty="Chưa có nguồn khách nào." />
        <PickList label="Chỉ khách vào chat qua link / QR" options={pageLinks.map((l) => ({ id: l.id, label: l.name }))} value={linkIds} onChange={setLinkIds} empty="Fanpage này chưa có link / QR nào." />
        <p className="text-xs text-muted-foreground">Không chọn gì = mọi khách còn trong 24 giờ của Fanpage.</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <span className="block text-sm font-medium">Gửi lúc</span>
            <Segmented
              label="Gửi lúc"
              value={when}
              options={WHEN_OPTIONS}
              onChange={(v) => {
                setWhen(v)
                if (v === "later" && !scheduleAt) setScheduleAt(toLocalInput(new Date(Date.now() + 60 * 60_000)))
              }}
            />
          </div>
          {scheduleOn && (
            <Input
              type="datetime-local"
              value={scheduleAt}
              min={toLocalInput(new Date(Date.now() + 2 * 60_000))}
              max={toLocalInput(new Date(Date.now() + MAX_AHEAD_MS))}
              onChange={(e) => setScheduleAt(e.target.value)}
              aria-label="Ngày giờ gửi"
              className="w-auto"
            />
          )}
          <span className="flex-1" />
          <Button variant="outline" disabled={pending || !pageId} onClick={async () => { if (await saveDraft()) { toast.success("Đã lưu nháp"); onDone?.() } }}>Lưu nháp</Button>
          <Button disabled={pending || !!problem || !!schedErr || !pageId || nobodyNow} onClick={() => setConfirm(true)}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : scheduleOn ? <CalendarClock className="size-4" /> : <Send className="size-4" />}
            {sendLabel}
          </Button>
        </div>
        {nobodyNow && (
          <p className="text-xs text-muted-foreground" role="status">Chưa có khách nào nhắn Fanpage trong 24 giờ qua khớp bộ lọc nên chưa gửi ngay được — chọn «Hẹn giờ» hoặc đổi bộ lọc.</p>
        )}
        {scheduleOn &&
          (schedErr ? (
            <p className="text-xs text-destructive">{schedErr}</p>
          ) : (
            <p className="text-xs text-muted-foreground">Danh sách người nhận chốt lúc tới giờ: khách nhắn Fanpage trong 24 giờ trước giờ gửi.</p>
          ))}
      </div>
      <PhoneFrame
        pageName={pageName}
        lines={[
          { kind: "note", text: "Tin mới từ Fanpage" },
          { kind: "page", text: text.trim() ? broadcastPreviewText(text, sample) : "Nội dung tin hiện ở đây" },
        ]}
        footer={sample ? `Khách mẫu: ${sample} · chỉ xem thử` : "Chỉ xem thử"}
        className="max-lg:mx-auto max-lg:w-full max-lg:max-w-[340px]"
      />
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        tone="default"
        title={scheduleOn ? "Hẹn gửi tin hàng loạt?" : "Gửi tin hàng loạt?"}
        description={
          scheduleOn ? (
            <>Tin sẽ gửi lúc <b>{new Date(scheduleAt).toLocaleString("vi-VN")}</b> cho khách nhắn Fanpage trong 24 giờ trước đó. Huỷ được trước giờ gửi.</>
          ) : (
            <>Gửi ngay cho <b>{preview?.eligible ?? 0}</b> khách. Tin đã gửi không thu hồi được.</>
          )
        }
        confirmLabel={scheduleOn ? "Hẹn gửi" : "Gửi"}
        pending={pending}
        onConfirm={send}
      />
    </div>
  )
}

function RecipientsList({ id }: { id: number }) {
  const r = useBroadcastRecipients(id, true)
  if (r.isLoading) return <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Đang tải" />
  if (r.isError) return <p className="text-sm text-destructive">Không tải được người nhận.</p>
  if (!r.data?.length) return <p className="text-sm text-muted-foreground">Chưa có người nhận — danh sách chốt lúc bắt đầu gửi.</p>
  return (
    <ul className="max-h-64 divide-y overflow-y-auto text-sm" data-testid="broadcast-recipients">
      {r.data.map((x) => (
        <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
          <span className="font-medium">{x.customer_name ?? `Hội thoại #${x.conversation_id}`}</span>
          <Badge variant={x.status === "sent" ? "success" : x.status === "failed" ? "destructive" : "secondary"}>{RECIPIENT_STATUS[x.status] ?? x.status}</Badge>
          {x.note && <span className="text-xs text-muted-foreground">{x.note}</span>}
        </li>
      ))}
    </ul>
  )
}

function BroadcastCard({ b, pages, sources, highlight }: { b: Broadcast; pages: FacebookPageView[]; sources: SimpleOption[]; highlight: boolean }) {
  const aiOn = useAiAgentEnabled()
  const m = useBroadcastMutations()
  const [edit, setEdit] = useState(false)
  const [del, setDel] = useState(false)
  const [stop, setStop] = useState(false)
  const [showList, setShowList] = useState(highlight)
  const live = b.status === "scheduled" || b.status === "sending"
  const when = b.scheduled_at ? new Date(b.scheduled_at).toLocaleString("vi-VN") : null
  return (
    <Card id={`broadcast-${b.id}`} className={cn(highlight && "ring-2 ring-primary")} data-testid="broadcast-card">
      <CardContent className="space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold">{b.name}</p>
          <Badge variant={b.status === "done" ? "success" : b.status === "sending" || b.status === "scheduled" ? "soft" : "secondary"}>{BROADCAST_STATUS[b.status]}</Badge>
          {aiOn && b.source === "mcp" && <Badge variant="outline">Tạo qua trợ lý AI</Badge>}
        </div>
        <p className="text-xs text-muted-foreground">
          Fanpage {b.page_name ?? b.page_id}
          {when && <> · {b.status === "scheduled" ? "gửi lúc" : "bắt đầu"} {when}</>}
        </p>
        <p className="line-clamp-2 whitespace-pre-line text-sm">{b.text}</p>
        {b.status !== "draft" && b.status !== "scheduled" && (
          <p className="text-sm">
            Đã gửi <b>{b.sent}</b>/{b.total}
            {b.failed > 0 && <> · <span className="text-destructive">{b.failed} lỗi</span></>}
            {b.skipped > 0 && <> · {b.skipped} bỏ qua (quá 24 giờ)</>}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {b.status === "draft" && <Button size="sm" variant="outline" onClick={() => setEdit(true)}><Pencil className="size-4" /> Sửa & gửi</Button>}
          {b.status !== "draft" && b.status !== "scheduled" && (
            <Button size="sm" variant="outline" aria-expanded={showList} onClick={() => setShowList((x) => !x)}><Users className="size-4" /> Người nhận</Button>
          )}
          {live && <Button size="sm" variant="outline" onClick={() => setStop(true)}><Ban className="size-4" /> Huỷ gửi</Button>}
          {!live && (
            <Button size="sm" variant="ghost" className="ml-auto text-red-600" onClick={() => setDel(true)} aria-label={`Xoá lượt gửi ${b.name}`}><Trash2 className="size-4" /></Button>
          )}
        </div>
        {showList && <RecipientsList id={b.id} />}
      </CardContent>
      {edit && (
        <Dialog open={edit} onOpenChange={setEdit}>
          <DialogContent className="sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle>Sửa lượt gửi</DialogTitle>
              <DialogDescription>Chỉ khách nhắn Fanpage trong 24 giờ trước lúc gửi mới nhận được tin.</DialogDescription>
            </DialogHeader>
            <BroadcastComposer page={pages.find((p) => p.page_id === b.page_id) ?? null} sources={sources} broadcast={b} onDone={() => setEdit(false)} />
          </DialogContent>
        </Dialog>
      )}
      <ConfirmDialog
        open={stop}
        onOpenChange={setStop}
        title="Huỷ lượt gửi?"
        description={<>Khách chưa nhận tin của <b>{b.name}</b> sẽ không nhận nữa. Tin đã gửi giữ nguyên.</>}
        confirmLabel="Huỷ gửi"
        cancelLabel="Đóng"
        pending={m.cancel.isPending}
        onConfirm={() => m.cancel.mutate(b.id, { onSuccess: () => { toast.success("Đã huỷ lượt gửi"); setStop(false) }, onError: (e) => toast.error(apiErrorMessage(e, "Không huỷ được")) })}
      />
      <ConfirmDialog
        open={del}
        onOpenChange={setDel}
        title="Xoá lượt gửi?"
        description={<>Lượt <b>{b.name}</b> và danh sách người nhận sẽ bị xoá. Tin đã gửi vẫn nằm trong hộp thư và lịch sử khách.</>}
        confirmLabel="Xoá lượt gửi"
        pending={m.remove.isPending}
        onConfirm={() => m.remove.mutate(b.id, { onSuccess: () => { toast.success("Đã xoá lượt gửi"); setDel(false) }, onError: (e) => toast.error(apiErrorMessage(e, "Không xoá được")) })}
      />
    </Card>
  )
}

/**
 * Fanpage gửi tin: có bộ chọn Fanpage chung ở thanh bên (người quản lý kết nối) ⇒ đúng Page đang chọn, Page đó mất quyền /
 * đã tắt thì KHÔNG rơi về Page khác (`blocked`). Không có bộ chọn chung (thành viên không quản lý kết nối) ⇒ chọn trong màn.
 */
export function broadcastTarget(
  globalSelector: boolean,
  currentPageId: string | null,
  localPick: string,
  active: readonly FacebookPageView[],
): { page: FacebookPageView | null; blocked: boolean } {
  if (globalSelector) {
    const page = currentPageId ? active.find((p) => p.page_id === currentPageId) ?? null : null
    return { page, blocked: !page && !!currentPageId }
  }
  return { page: active.find((p) => p.page_id === localPick) ?? active[0] ?? null, blocked: false }
}

const AGENT_PHAN_KHUC: ScreenAgentDef = {
  name: "Phân khúc",
  role: "Gom nhóm khách và soạn tin gửi nhóm",
  actions: [
    { label: "Soạn tin gửi nhóm", hint: "Ô soạn ở đầu trang", href: "/marketing/chien-dich/messenger#bc-compose" },
    { label: "Xem khách nóng", hint: "Danh sách khách lọc sẵn", href: "/contacts?lead_label=hot" },
  ],
  asks: [
    "Ai bình luận bài gần nhất của Fanpage nhưng chưa để lại số điện thoại?",
    "Soạn giúp tin nhắc khách vừa hỏi giá quay lại đặt hàng, giọng thân thiện, dưới 300 chữ",
    "Trong khách còn nhắn được hôm nay, nhóm nào nên gửi tin trước?",
  ],
  can: ["Đếm người trong / ngoài 24 giờ trước khi gửi", "Soạn tin và hẹn giờ gửi nhóm (bạn xác nhận)", "Lọc người nhận theo nguồn khách và link / QR"],
  limits: ["Không gửi tin cho khách ngoài 24 giờ", "Gửi luôn hỏi lại bạn trước", "Không xoá lượt gửi"],
}

/** Khách hàng › Phân khúc & gửi tin: một tin cho nhiều khách qua Messenger của Fanpage đang chọn, chỉ khách trong 24 giờ. */
export function FacebookBroadcasts({ pages, sources, highlight }: { pages: FacebookPageView[]; sources: SimpleOption[]; highlight?: number }) {
  useScreenAgent(AGENT_PHAN_KHUC)
  const list = useBroadcasts(true)
  const fp = useCurrentFanpage()
  const [localPick, setLocalPick] = useState("")
  const [round, setRound] = useState(0)
  const active = pages.filter((p) => p.is_active)
  const globalSelector = fp.enabled && fp.pages.length > 0
  const { page, blocked } = broadcastTarget(globalSelector, fp.current?.page_id ?? null, localPick, active)
  const pageId = globalSelector ? fp.current?.page_id ?? null : page?.page_id ?? null
  const shown = (list.data ?? []).filter((b) => !pageId || b.page_id === pageId || b.id === highlight)
  return (
    <div className="space-y-6">
      {blocked ? (
        <div className="rounded-xl border bg-card p-4 text-sm" role="status">
          <p>Fanpage «{fp.current?.name}» đang mất quyền hoặc đã tắt nên chưa gửi tin được.</p>
          <Link href="/connections?muc=facebook" className="mt-2 inline-flex min-h-11 items-center font-semibold text-ax-primary-ink underline-offset-4 hover:underline">
            Nối lại Fanpage
          </Link>
        </div>
      ) : page ? (
        <section id="bc-compose" aria-labelledby="bc-compose-t" className="rounded-xl border bg-card p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 id="bc-compose-t" className="min-w-0 flex-1 text-base font-semibold">Gửi tin cho khách của {page.name}</h2>
            {!globalSelector && active.length > 1 && (
              <OptionSelect label="Fanpage" value={page.page_id} onChange={setLocalPick} options={active.map((p) => ({ value: p.page_id, label: p.name }))} className="h-9 w-[220px] max-sm:h-11 max-sm:w-full" />
            )}
          </div>
          <BroadcastComposer key={`${page.page_id}-${round}`} page={page} sources={sources} broadcast={null} onDone={() => setRound((r) => r + 1)} />
        </section>
      ) : (
        !fp.isLoading && <p className="text-sm text-muted-foreground">Cần một Fanpage đã nối và đang bật để gửi tin.</p>
      )}
      <section aria-labelledby="bc-list-t" className="space-y-3">
        <h2 id="bc-list-t" className="text-base font-semibold">Lượt đã gửi</h2>
        {list.isLoading && <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Đang tải" />}
        {list.isError && <p className="text-sm text-destructive">Không tải được danh sách lượt gửi.</p>}
        {list.isSuccess && shown.length === 0 && <EmptyState module="connections" icon={Megaphone} message="Chưa có lượt gửi nào." />}
        <div className="grid gap-3 xl:grid-cols-2">
          {shown.map((b) => <BroadcastCard key={b.id} b={b} pages={active} sources={sources} highlight={b.id === highlight} />)}
        </div>
      </section>
    </div>
  )
}

