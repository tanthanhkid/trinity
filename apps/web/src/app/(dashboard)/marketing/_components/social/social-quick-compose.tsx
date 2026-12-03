"use client"

import { useEffect, useRef, useState } from "react"
import { Clock, ImagePlus, Images, Loader2, Send, SlidersHorizontal, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { AX_INPUT_CLASS, Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { buttonVariants } from "@/components/ui/button-variants"
import { useOffline } from "@/components/offline-banner"
import { getApiErrorMessage } from "@/lib/api-client"
import { formatDateTime, todayVn } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  CAPTION_LIMITS,
  uploadSocialFile,
  useSocialMutations,
  useSocialSnippets,
  type SocialAccount,
  type SocialLibraryItem,
  type SocialMediaItem,
} from "@/hooks/use-social"
import { defaultSlot } from "./social-calendar"
import { scheduleError } from "./social-composer"
import { EMPTY_COMPOSER_STATE, type ComposerState } from "./social-draft-state"
import { SocialLibrary } from "./social-library"
import { SocialPreviewPanel } from "./social-preview"
import { SnippetMenu, SocialSnippetsDialog, insertSnippet, signaturePrefill } from "./social-snippets"

const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,.mov"

interface Upload {
  id: string
  name: string
  pct: number
  item?: SocialMediaItem
  error?: string
  libId?: number
}

/**
 * Ngăn «Tạo bài» bên phải (thiết kế 12/2026, desktop): soạn MỘT bài lên Fanpage đang chọn — nội dung, ảnh/video, ngày giờ,
 * bình luận đầu tiên, khung xem trước bài trên Fanpage; «Đăng ngay» / «Lên lịch» (luôn do người dùng bấm). Tuỳ chọn nâng cao
 * (lặp lại, hàng đợi, gắn UTM, nhiều Page) nằm ở màn soạn đầy đủ: «Thêm tuỳ chọn» lưu nháp rồi mở màn đó với nháp này.
 * Trạng thái giữ ở đây (ngăn đóng không mất chữ đang gõ) tới khi đăng/lên lịch xong hoặc bấm «Bỏ bài».
 */
export function SocialQuickCompose({
  open,
  onOpenChange,
  account,
  accounts,
  at,
  onOpenFull,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  /** Kênh đăng bài của Fanpage đang chọn; `null` khi chưa biết Fanpage ⇒ chọn trong `accounts`. */
  account: SocialAccount | null
  /** Kênh còn dùng được (chỉ dùng khi `account` null). */
  accounts: readonly SocialAccount[]
  /** Ngày giờ hẹn điền sẵn (YYYY-MM-DDTHH:mm, giờ máy) — mở từ một ngày trên lịch. */
  at?: string
  /** Mở màn soạn đầy đủ với nháp vừa lưu. */
  onOpenFull: (draftId: number) => void
}) {
  const offline = useOffline()
  const { create, saveDraft, publishDraft } = useSocialMutations()
  const [pickedId, setPickedId] = useState<number | null>(null)
  const target = account ?? accounts.find((a) => a.id === pickedId) ?? (accounts.length === 1 ? accounts[0] : null)
  const [draftId, setDraftId] = useState<number | undefined>(undefined)
  const [content, setContent] = useState("")
  const [first, setFirst] = useState("")
  const [uploads, setUploads] = useState<Upload[]>([])
  const [scheduleAt, setScheduleAt] = useState(() => defaultSlot(todayVn()))
  const [libOpen, setLibOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [discardAsk, setDiscardAsk] = useState(false)
  const textRef = useRef<HTMLTextAreaElement>(null)

  /** Người dùng đã chọn ngày/giờ (hoặc mở từ một ngày trên lịch) — chỉ khi đó nháp mới lưu giờ hẹn. */
  const [timeTouched, setTimeTouched] = useState(false)
  const hasWorkRef = useRef(false)
  // Mở từ một ngày trên lịch ⇒ điền giờ hẹn của ngày đó. Mở trống và chưa soạn gì ⇒ giờ gợi ý tính lại theo lúc mở.
  useEffect(() => {
    if (!open) return
    if (at) {
      setScheduleAt(at)
      setTimeTouched(true)
    } else if (!hasWorkRef.current) {
      setScheduleAt(defaultSlot(todayVn()))
      setTimeTouched(false)
    }
  }, [open, at])

  // Bài mới trống: điền sẵn chữ ký mặc định một lần khi danh sách mẫu về (như màn soạn đầy đủ).
  const snippetsQ = useSocialSnippets()
  const [prefill, setPrefill] = useState<string | null>(null)
  const [refill, setRefill] = useState(0)
  /** Mỗi bài mới điền chữ ký đúng một lần (đặt lại khi đăng xong / bỏ bài). */
  const prefilled = useRef(false)
  useEffect(() => {
    if (prefilled.current || !snippetsQ.isSuccess) return
    prefilled.current = true
    const pre = signaturePrefill(snippetsQ.data)
    if (!pre) return
    setContent((c) => (c === "" ? pre : c))
    setPrefill(pre)
  }, [snippetsQ.isSuccess, snippetsQ.data, refill])

  const uploading = uploads.some((u) => !u.item && !u.error)
  const media = uploads.flatMap((u) => (u.item ? [u.item] : []))
  const typed = prefill !== null && content === prefill ? "" : content.trim()
  const empty = !typed && media.length === 0
  const limit = CAPTION_LIMITS.facebook
  const tooLong = content.length > limit
  const schedErr = scheduleError(scheduleAt)
  const busy = create.isPending || saveDraft.isPending || publishDraft.isPending
  const hasWork = Boolean(typed) || uploads.length > 0 || Boolean(first.trim())
  useEffect(() => {
    hasWorkRef.current = hasWork
  }, [hasWork])

  const addFiles = (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) {
      const id = `${Date.now()}-${Math.random()}`
      setUploads((u) => [...u, { id, name: file.name, pct: 0 }])
      const patch = (p: Partial<Upload>) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, ...p } : x)))
      uploadSocialFile(file, (pct) => patch({ pct }))
        .then((item) => patch({ item, pct: 100 }))
        .catch((err) => patch({ error: getApiErrorMessage(err, "Tải tệp không thành công") }))
    }
  }
  const pickedKeys = media.map((m) => m.key)
  const togglePick = (m: SocialLibraryItem) =>
    setUploads((u) =>
      u.some((x) => x.item?.key === m.key)
        ? u.filter((x) => x.item?.key !== m.key)
        : [...u, { id: `lib-${m.key}`, name: m.name, pct: 100, item: { key: m.key, type: m.type, content_type: m.content_type, size: m.size }, libId: m.id }],
    )

  const targets = target ? [{ account_id: target.id, caption: null, options: first.trim() ? { first_comment: first.trim() } : undefined }] : []

  const reset = () => {
    setDraftId(undefined)
    setContent("")
    setFirst("")
    setUploads([])
    setScheduleAt(defaultSlot(todayVn()))
    setTimeTouched(false)
    setPrefill(null)
    prefilled.current = false
    setRefill((n) => n + 1)
  }

  /** Trạng thái ô soạn lưu vào nháp — màn soạn đầy đủ mở lại đúng như vậy. */
  const draftBody = (mode: "draft" | "now" | "schedule" = "draft") => {
    // Nháp chỉ giữ giờ hẹn khi người dùng đã chọn giờ (giờ gợi ý sẵn không tính); «Lên lịch» luôn có giờ.
    const keepTime = mode === "schedule" || (mode === "draft" && timeTouched)
    const ui: ComposerState = {
      ...EMPTY_COMPOSER_STATE,
      content,
      selected: target ? [target.id] : [],
      captions: {},
      openCaption: {},
      fbFirst: target && first.trim() ? { [target.id]: first } : {},
      scheduleOn: keepTime && Boolean(scheduleAt),
      scheduleAt,
      uploads: uploads.flatMap((u) => (u.item ? [{ name: u.name, item: u.item, libId: u.libId }] : [])),
    }
    // «Đăng ngay» qua nháp: giờ của nháp phải trống, không thì máy chủ đăng theo giờ đã lưu.
    const when = keepTime && scheduleAt && !schedErr ? new Date(scheduleAt).toISOString() : null
    return {
      content,
      media: uploads.flatMap((u) => (u.item ? [{ key: u.item.key, name: u.name }] : [])),
      targets,
      scheduled_at: when,
      ui: ui as unknown as Record<string, unknown>,
    }
  }

  const saveAsDraft = (then?: (id: number) => void) =>
    saveDraft.mutate(
      { id: draftId, body: draftBody() },
      {
        onSuccess: (d) => {
          setDraftId(d.id)
          if (then) then(d.id)
          else toast.success("Đã lưu bài nháp.", { description: "Mở lại ở tab Bản nháp." })
        },
        onError: (err) => toast.error(getApiErrorMessage(err, "Không lưu được bài nháp")),
      },
    )

  /** `mode` truyền thẳng vào (không đọc lại state vừa đặt). */
  const submit = (mode: "now" | "schedule") => {
    if (!target) return
    const scheduledAt = mode === "schedule" ? new Date(scheduleAt).toISOString() : null
    const run = draftId
      ? saveDraft.mutateAsync({ id: draftId, body: draftBody(mode) }).then((d) => publishDraft.mutateAsync({ id: d.id, scheduled_at: scheduledAt, expected_updated_at: d.updated_at }))
      : create.mutateAsync({ content, scheduled_at: scheduledAt, media_keys: media.map((m) => m.key), targets })
    run.then(
      (p) => {
        toast.success(p.scheduled_at ? `Đã lên lịch lúc ${formatDateTime(p.scheduled_at)}` : `Đang đăng lên ${target.name}…`)
        reset()
        onOpenChange(false)
      },
      (err) => toast.error(getApiErrorMessage(err, "Không tạo được bài đăng")),
    )
  }

  const blocker = offline
    ? "Đang mất mạng — chưa gửi được."
    : !target ? "Chọn Fanpage để đăng."
    : target.status !== "active" ? "Fanpage cần nối lại trước khi đăng."
    : uploading ? "Đang tải tệp lên…"
    : empty ? "Chưa có nội dung."
    : tooLong ? "Nội dung quá dài."
    : null
  const cannot = Boolean(blocker) || busy
  const canDraft = !busy && !uploading && !offline && (Boolean(typed) || media.length > 0)

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        {/* Rộng hết màn dưới 760px: lớp gốc `data-[side=right]:w-3/4` mạnh hơn `w-*` thường nên ghi đè bằng đúng biến thể đó (390px từng chừa ~100px nền, ô Ngày bị cắt). */}
        <SheetContent side="right" showCloseButton={false} className="gap-0 p-0 data-[side=right]:w-full sm:max-w-[760px]" initialFocus={textRef}>
          <SheetHeader className="flex-row items-center gap-2 border-b border-ax-line px-5 py-3">
            <div className="min-w-0 flex-1">
              <SheetTitle className="ax-text-subhead text-ax-ink">Tạo bài</SheetTitle>
              <SheetDescription className="truncate text-[13px] text-ax-ink-2">
                {target ? `Đăng lên Fanpage ${target.name}` : "Chọn Fanpage để đăng"}
              </SheetDescription>
            </div>
            <button type="button" onClick={() => onOpenChange(false)} aria-label="Đóng" className="flex size-10 cursor-pointer items-center justify-center rounded-full text-ax-ink-2 outline-none hover:bg-ax-hover focus-visible:shadow-[var(--ax-focus-ring)]">
              <X className="size-5" aria-hidden />
            </button>
          </SheetHeader>

          <div className="grid min-h-0 flex-1 items-start gap-5 overflow-y-auto p-5 md:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex min-w-0 flex-col gap-4">
              {!account && accounts.length > 1 && (
                <div>
                  <label htmlFor="qc-page" className="mb-1.5 block text-[13px] font-semibold text-ax-ink-2">Fanpage</label>
                  <select id="qc-page" value={target?.id ?? ""} onChange={(e) => setPickedId(Number(e.target.value) || null)} className={cn(AX_INPUT_CLASS, "w-full")}>
                    <option value="">Chọn Fanpage…</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor="qc-content" className="mb-1.5 block text-[13px] font-semibold text-ax-ink-2">Nội dung</label>
                <Textarea id="qc-content" ref={textRef} rows={6} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Viết nội dung bài. Xuống dòng, link và hashtag giữ nguyên." className={cn(AX_INPUT_CLASS, "h-auto min-h-36 py-2.5 leading-normal")} />
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <SnippetMenu onInsert={(c) => setContent((x) => insertSnippet(x, c))} onManage={() => setSnippetsOpen(true)} />
                  <span className={cn("text-[13px] tabular-nums", tooLong ? "font-medium text-[var(--ax-danger-ink)]" : "text-ax-ink-3")}>
                    {content.length.toLocaleString("vi-VN")}/{limit.toLocaleString("vi-VN")}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <label className={cn(buttonVariants({ variant: "ax-secondary", size: "ax" }), "cursor-pointer focus-within:shadow-[var(--ax-focus-ring)]")}>
                  <ImagePlus className="size-4 text-ax-primary" aria-hidden /> Thêm ảnh / video
                  <input type="file" multiple accept={ACCEPT} className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = "" }} />
                </label>
                <Button type="button" variant="ax-secondary" size="ax" onClick={() => setLibOpen(true)}>
                  <Images className="size-4 text-ax-primary" aria-hidden /> Chọn từ thư viện
                </Button>
              </div>
              {uploads.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {uploads.map((u) => (
                    <li key={u.id} className="relative flex min-h-16 w-28 flex-col justify-end gap-0.5 rounded-ax-field bg-ax-primary-soft p-2 text-[12px] font-semibold text-ax-primary-ink">
                      <span className="truncate pr-6" title={u.name}>{u.name}</span>
                      {u.error ? <span className="font-normal text-[var(--ax-danger-ink)]">{u.error}</span> : u.item ? <span className="font-normal text-ax-ink-2">{u.item.type === "video" ? "video" : "ảnh"}</span> : <span className="font-normal tabular-nums text-ax-ink-2">{u.pct}%</span>}
                      <button type="button" aria-label={`Bỏ ${u.name}`} onClick={() => setUploads((x) => x.filter((y) => y.id !== u.id))} className="absolute top-1 right-1 flex size-7 cursor-pointer items-center justify-center rounded-full bg-ax-surface outline-none focus-visible:shadow-[var(--ax-focus-ring)]">
                        <X className="size-3 text-ax-ink-2" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="qc-date" className="mb-1.5 block text-[13px] font-semibold text-ax-ink-2">Ngày</label>
                  <Input id="qc-date" type="date" variant="ax" value={scheduleAt.slice(0, 10)} onChange={(e) => { setTimeTouched(true); setScheduleAt(e.target.value ? `${e.target.value}T${scheduleAt.slice(11, 16) || "09:00"}` : "") }} aria-invalid={Boolean(schedErr) || undefined} className="w-full" />
                </div>
                <div>
                  <label htmlFor="qc-time" className="mb-1.5 block text-[13px] font-semibold text-ax-ink-2">Giờ</label>
                  <Input id="qc-time" type="time" variant="ax" value={scheduleAt.slice(11, 16)} onChange={(e) => { setTimeTouched(true); setScheduleAt(e.target.value ? `${scheduleAt.slice(0, 10) || todayVn()}T${e.target.value}` : scheduleAt.slice(0, 10)) }} aria-invalid={Boolean(schedErr) || undefined} className="w-full" />
                </div>
              </div>
              <p className={cn("-mt-2 text-[13px]", schedErr ? "text-[var(--ax-danger-ink)]" : "text-ax-ink-2")}>
                {schedErr ?? "Bấm «Lên lịch» để bài tự lên Fanpage đúng giờ này; «Đăng ngay» bỏ qua giờ hẹn."}
              </p>

              <details className="rounded-ax-field border border-ax-line px-3.5 py-2.5 text-sm" open={Boolean(first)}>
                <summary className="cursor-pointer font-semibold text-ax-ink select-none">Bình luận đầu tiên (tuỳ chọn)</summary>
                <Textarea rows={2} maxLength={8000} value={first} onChange={(e) => setFirst(e.target.value)} placeholder="Vd link mua hàng, hashtag" aria-label="Bình luận đầu tiên" className={cn(AX_INPUT_CLASS, "mt-2 h-auto py-2.5 leading-normal")} />
                <p className="mt-1 text-[13px] text-ax-ink-2">Fanpage tự bình luận ngay dưới bài vừa đăng.</p>
              </details>

              <button type="button" disabled={!canDraft} onClick={() => saveAsDraft(onOpenFull)} className="inline-flex min-h-10 cursor-pointer items-center gap-2 self-start rounded text-sm font-semibold text-ax-primary outline-none hover:underline focus-visible:shadow-[var(--ax-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50">
                <SlidersHorizontal className="size-4" aria-hidden /> Thêm tuỳ chọn: lặp lại, hàng đợi, gắn mã theo dõi link
              </button>
            </div>

            <figure className="m-0 flex min-w-0 flex-col gap-2 md:sticky md:top-0">
              {target ? (
                <SocialPreviewPanel
                  libIds={Object.fromEntries(uploads.flatMap((u) => (u.item ? [[u.item.key, u.libId] as const] : [])))}
                  body={{ content, media_keys: media.map((m) => m.key), targets, ...(schedErr ? {} : { scheduled_at: new Date(scheduleAt).toISOString() }) }}
                />
              ) : (
                <p className="rounded-ax-field border border-dashed border-ax-line p-4 text-sm text-ax-ink-2">Chọn Fanpage để xem trước.</p>
              )}
              <figcaption className="text-center text-[13px] text-ax-ink-2">Người theo dõi Fanpage sẽ thấy như thế này</figcaption>
            </figure>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-ax-line px-5 py-3">
            {hasWork ? (
              <Button type="button" variant="ax-ghost" size="ax" onClick={() => setDiscardAsk(true)}>Bỏ bài</Button>
            ) : (
              <Button type="button" variant="ax-ghost" size="ax" onClick={() => onOpenChange(false)}>Huỷ</Button>
            )}
            {blocker && hasWork && <span role="status" className="text-[13px] text-ax-warn">{blocker}</span>}
            <span className="flex-1" />
            <Button type="button" variant="ax-secondary" size="ax" disabled={!canDraft} onClick={() => saveAsDraft()}>
              {saveDraft.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />} Lưu nháp
            </Button>
            <Button type="button" variant="ax-secondary" size="ax" disabled={cannot} onClick={() => submit("now")}>
              <Send className="size-4" aria-hidden /> Đăng ngay
            </Button>
            <Button type="button" variant="ax-primary" size="ax" disabled={cannot || Boolean(schedErr)} onClick={() => submit("schedule")}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Clock className="size-4" aria-hidden />} Lên lịch
            </Button>
          </div>
          {/* Hộp thoại con nằm trong ngăn để bấm/gõ trong chúng không bị coi là bấm ra ngoài ngăn. */}
          <SocialSnippetsDialog open={snippetsOpen} onOpenChange={setSnippetsOpen} />
          <Dialog open={libOpen} onOpenChange={setLibOpen}>
            <DialogContent className="sm:max-w-4xl">
              <DialogHeader>
                <DialogTitle>Chọn từ thư viện</DialogTitle>
                <DialogDescription>Bấm vào ảnh/video để thêm vào bài, bấm lần nữa để bỏ.</DialogDescription>
              </DialogHeader>
              <div className="max-h-[60vh] overflow-y-auto pr-1">
                <SocialLibrary pick={{ selected: pickedKeys, onToggle: togglePick }} />
              </div>
              <DialogFooter>
                <Button type="button" variant="ax-primary" size="ax" onClick={() => setLibOpen(false)}>Xong{pickedKeys.length ? ` (${pickedKeys.length} tệp)` : ""}</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Dialog open={discardAsk} onOpenChange={setDiscardAsk}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Bỏ bài đang soạn?</DialogTitle>
                <DialogDescription>Lưu nháp để mở lại ở tab Bản nháp, hoặc bỏ bài này.</DialogDescription>
              </DialogHeader>
              <DialogFooter className="max-sm:flex-col-reverse">
                <Button type="button" variant="ax-secondary" size="ax" onClick={() => { setDiscardAsk(false); reset(); onOpenChange(false) }}>Bỏ bài</Button>
                <Button type="button" variant="ax-secondary" size="ax" onClick={() => setDiscardAsk(false)}>Tiếp tục soạn</Button>
                <Button type="button" variant="ax-primary" size="ax" disabled={!canDraft} onClick={() => saveAsDraft(() => { setDiscardAsk(false); reset(); onOpenChange(false); toast.success("Đã lưu bài nháp.") })}>Lưu nháp rồi đóng</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </SheetContent>
      </Sheet>

    </>
  )
}

