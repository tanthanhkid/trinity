"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, History, LayoutTemplate, Loader2, Pencil, Play, Plus, Square, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { PhoneFrame, type PhoneLine } from "@/components/fb/phone-frame"
import { Segmented } from "@/components/fb/segmented"
import { useScreenAgent, type ScreenAgentDef } from "@/components/fb/screen-agent"
import { MauEmpty, MAU_ROUTE, PageLockNote, pageUsable } from "@/components/fb/mau/mau-ui"
import { cn } from "@/lib/utils"
import { OptionSelect } from "./option-select"
import { answer, checkSteps, openerLines, previewPath, runFrom, waitLabel, type SimWaiting } from "./facebook-flows-sim"
import {
  useChatLinks,
  useFlowRuns,
  useMessageFlowMutations,
  useMessageFlows,
  type FacebookPageView,
  type FlowAsk,
  type FlowRunStatus,
  type FlowStep,
  type FlowTrigger,
  type MessageFlow,
} from "./use-facebook"
import { apiErrorMessage } from "./webhook-types"

export const TRIGGER_LABELS: Record<FlowTrigger, string> = {
  keyword: "Khách nhắn có từ khoá",
  chat_link: "Khách vào qua link / QR",
  first_message: "Tin đầu tiên của khách mới",
}
const ASK_LABELS: Record<FlowAsk, string> = { phone: "Số điện thoại", email: "Email", note: "Câu trả lời tự do (ghi chú)" }
const RUN_LABELS: Record<FlowRunStatus, string> = {
  waiting_button: "Chờ khách bấm nút",
  waiting_answer: "Chờ khách trả lời",
  scheduled: "Chờ tới giờ gửi",
  sending: "Đang gửi",
  done: "Đi hết kịch bản",
  stopped: "Đã dừng",
  expired: "Quá 24 giờ",
  failed: "Lỗi",
}
const MAX_STEPS = 20
const MAX_BUTTONS = 10
const NEXT_STEP = "__next"
const END = "__end"
const LINK_ROUTE = "/marketing/tu-dong/link-chat"

/** Cách đi tiếp sau một bước. */
type StepKind = "auto" | "buttons" | "ask"
const kindOf = (s: FlowStep): StepKind => (s.buttons?.length ? "buttons" : s.ask ? "ask" : "auto")

/** Bản sao bước bỏ các trường đã chọn. */
function without(s: FlowStep, ...keys: Array<keyof FlowStep>): FlowStep {
  const c = { ...s }
  for (const k of keys) delete c[k]
  return c
}

/** Mã bước mới chưa dùng: s1, s2… */
export function newStepId(steps: FlowStep[]): string {
  const used = new Set(steps.map((s) => s.id))
  for (let i = steps.length + 1; ; i++) if (!used.has(`s${i}`)) return `s${i}`
}

/** Nhãn ngắn cho một bước trong ô chọn "đi tới". */
const stepLabel = (steps: FlowStep[], id: string) => {
  const i = steps.findIndex((s) => s.id === id)
  const s = steps[i]
  return s ? `Bước ${i + 1}: ${s.text.slice(0, 30) || "(chưa có nội dung)"}` : id
}

/** Kiểm nhanh phía trình duyệt (máy chủ kiểm lại đầy đủ). Trả câu lỗi đầu tiên hoặc null. */
export function flowProblem(name: string, trigger: FlowTrigger, keywords: string[], linkId: string, steps: FlowStep[]): string | null {
  if (!name.trim()) return "Đặt tên cho kịch bản"
  if (trigger === "keyword" && !keywords.length) return "Nhập ít nhất một từ khoá"
  if (trigger === "chat_link" && !linkId) return "Chọn link / QR mở chat"
  if (!steps.length) return "Thêm ít nhất một bước"
  for (const [i, s] of steps.entries()) {
    if (!s.text.trim()) return `Bước ${i + 1}: chưa có nội dung tin`
    if (s.buttons?.some((b) => !b.title.trim())) return `Bước ${i + 1}: có nút chưa đặt chữ`
  }
  return null
}

function StepEditor({ steps, index, onChange, onMove, onRemove }: {
  steps: FlowStep[]
  index: number
  onChange: (s: FlowStep) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}) {
  const s = steps[index]
  const kind = kindOf(s)
  const others = steps.filter((x) => x.id !== s.id)
  const targetOptions = [...others.map((x) => ({ value: x.id, label: stepLabel(steps, x.id) })), { value: END, label: "Kết thúc kịch bản" }]
  const setKind = (k: StepKind) => {
    const rest = without(s, "buttons", "ask")
    if (k === "buttons") onChange({ ...rest, buttons: [{ title: "", next: null }] })
    else if (k === "ask") onChange({ ...rest, ask: "phone" })
    else onChange(rest)
  }
  const autoNext = s.next === undefined ? NEXT_STEP : s.next === null ? END : s.next
  return (
    <Card data-testid="flow-step">
      <CardContent className="space-y-3 p-3">
        <div className="flex items-center gap-2">
          <p className="text-sm font-semibold">Bước {index + 1}</p>
          <span className="text-xs text-muted-foreground">mã {s.id}</span>
          <div className="ml-auto flex gap-1">
            <Button size="icon" variant="ghost" className="size-8" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Đưa bước ${index + 1} lên`}><ArrowUp className="size-4" /></Button>
            <Button size="icon" variant="ghost" className="size-8" disabled={index === steps.length - 1} onClick={() => onMove(1)} aria-label={`Đưa bước ${index + 1} xuống`}><ArrowDown className="size-4" /></Button>
            <Button size="icon" variant="ghost" className="size-8" disabled={steps.length === 1} onClick={onRemove} aria-label={`Xoá bước ${index + 1}`}><Trash2 className="size-4" /></Button>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`flow-step-${s.id}`}>Nội dung tin</Label>
          <Textarea id={`flow-step-${s.id}`} value={s.text} maxLength={2000} rows={3} onChange={(e) => onChange({ ...s, text: e.target.value })} placeholder="Chào {ten}! Mình có thể giúp gì cho bạn?" />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Chờ trước khi gửi (phút)
            <Input
              type="number"
              min={0}
              max={1380}
              value={s.wait_minutes ?? 0}
              onChange={(e) => {
                const w = Math.max(0, Math.min(1380, Math.floor(Number(e.target.value) || 0)))
                const rest = without(s, "wait_minutes")
                onChange(w ? { ...rest, wait_minutes: w } : rest)
              }}
              className="h-8 w-28 max-sm:h-11"
              aria-label={`Chờ trước khi gửi bước ${index + 1}`}
            />
          </label>
          <OptionSelect
            label="Sau khi gửi"
            value={kind}
            onChange={(v) => setKind(v as StepKind)}
            options={[
              { value: "auto", label: "Đi tiếp" },
              { value: "buttons", label: "Hiện nút cho khách chọn" },
              { value: "ask", label: "Hỏi và lưu câu trả lời" },
            ]}
            className="h-8 w-[210px] text-sm max-sm:h-11 max-sm:w-full"
          />
          {kind === "auto" && (
            <OptionSelect
              label="Đi tới"
              value={autoNext}
              onChange={(v) => {
                const rest = without(s, "next")
                onChange(v === NEXT_STEP ? rest : { ...rest, next: v === END ? null : v })
              }}
              options={[{ value: NEXT_STEP, label: "Bước kế tiếp" }, ...targetOptions]}
              className="h-8 w-[220px] text-sm max-sm:h-11 max-sm:w-full"
            />
          )}
          {kind === "ask" && (
            <OptionSelect
              label="Lưu vào"
              value={s.ask ?? "phone"}
              onChange={(v) => onChange({ ...s, ask: v as FlowAsk })}
              options={(Object.keys(ASK_LABELS) as FlowAsk[]).map((k) => ({ value: k, label: ASK_LABELS[k] }))}
              className="h-8 w-[220px] text-sm max-sm:h-11 max-sm:w-full"
            />
          )}
        </div>
        {kind === "buttons" && (
          <div className="space-y-2">
            {s.buttons?.map((b, j) => (
              <div key={j} className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Chữ trên nút {j + 1}
                  <Input
                    value={b.title}
                    maxLength={20}
                    onChange={(e) => onChange({ ...s, buttons: s.buttons?.map((x, k) => (k === j ? { ...x, title: e.target.value } : x)) })}
                    className="h-8 w-40 max-sm:h-11"
                    placeholder="vd Xem học phí"
                  />
                </label>
                <OptionSelect
                  label="Khách bấm thì đi tới"
                  value={b.next ?? END}
                  onChange={(v) => onChange({ ...s, buttons: s.buttons?.map((x, k) => (k === j ? { ...x, next: v === END ? null : v } : x)) })}
                  options={targetOptions}
                  className="h-8 w-[220px] text-sm max-sm:h-11 max-sm:w-full"
                />
                <Button size="icon" variant="ghost" className="size-8" disabled={(s.buttons?.length ?? 0) <= 1} onClick={() => onChange({ ...s, buttons: s.buttons?.filter((_x, k) => k !== j) })} aria-label={`Bỏ nút ${j + 1}`}>
                  <X className="size-4" />
                </Button>
              </div>
            ))}
            <Button size="sm" variant="outline" disabled={(s.buttons?.length ?? 0) >= MAX_BUTTONS} onClick={() => onChange({ ...s, buttons: [...(s.buttons ?? []), { title: "", next: null }] })}>
              <Plus className="size-4" /> Thêm nút
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function RunsList({ flowId }: { flowId: number }) {
  const runs = useFlowRuns(flowId, true)
  if (runs.isLoading) return <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Đang tải" />
  if (runs.isError) return <p className="text-sm text-destructive">Không tải được lượt chạy.</p>
  if (!runs.data?.length) return <p className="text-sm text-muted-foreground">Chưa có khách nào đi qua kịch bản này.</p>
  return (
    <ul className="divide-y text-sm" data-testid="flow-runs">
      {runs.data.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
          <span className="font-medium">{r.customer_name ?? `Hội thoại #${r.conversation_id}`}</span>
          <Badge variant={r.status === "done" ? "success" : r.status === "failed" ? "destructive" : "secondary"}>{RUN_LABELS[r.status] ?? r.status}</Badge>
          {r.step_id && <span className="text-xs text-muted-foreground">ở bước {r.step_id}</span>}
          {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
          <span className="ml-auto text-xs text-muted-foreground">{new Date(r.started_at).toLocaleString("vi-VN")}</span>
        </li>
      ))}
    </ul>
  )
}

/** Một dòng tiêu đề cho bước trong danh sách. */
export function stepTitle(s: FlowStep): string {
  const wait = s.wait_minutes ? `Chờ ${waitLabel(s.wait_minutes)} rồi ` : ""
  const what = s.buttons?.length
    ? `gửi tin và ${s.buttons.length} nút cho khách chọn`
    : s.ask
      ? `hỏi ${ASK_LABELS[s.ask].toLowerCase()} và chờ trả lời`
      : "gửi tin"
  const t = wait + what
  return t.charAt(0).toUpperCase() + t.slice(1)
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
function reducedMotion() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch {
    return true
  }
}

/**
 * «Chạy thử từ đầu»: phát lần lượt trong khung điện thoại, có «đang soạn…», khách bấm nút để rẽ nhánh — chạy trên
 * trình duyệt từ định nghĩa kịch bản đang sửa, KHÔNG gửi gì.
 */
function useFlowSimulator(steps: FlowStep[], opener: PhoneLine[]) {
  const [lines, setLines] = useState<PhoneLine[] | null>(null)
  const [waiting, setWaiting] = useState<SimWaiting | null>(null)
  const token = useRef(0)
  const seq = useRef(0)
  const latest = useRef({ steps, opener })
  useEffect(() => { latest.current = { steps, opener } }, [steps, opener])
  const play = useCallback(async (from: string | null, prefix: PhoneLine[]) => {
    const t = ++token.current
    const { steps: st } = latest.current
    const res = runFrom(st, from)
    const quick = reducedMotion()
    let acc = prefix
    setWaiting(null)
    setLines(acc)
    for (const l of res.lines) {
      if (l.kind === "page" && !quick) {
        setLines([...acc, { kind: "typing", id: "typing" }])
        await delay(700)
        if (t !== token.current) return
      }
      acc = [...acc, { ...l, id: `${l.id ?? "l"}#${++seq.current}` }]
      setLines(acc)
    }
    if (res.waiting.kind === "end") {
      acc = [...acc, { kind: "note", id: `end#${++seq.current}`, text: res.waiting.reason }]
      setLines(acc)
    }
    setWaiting(res.waiting)
  }, [])
  const start = useCallback(() => {
    const { steps: st, opener: op } = latest.current
    void play(st[0]?.id ?? null, op.map((l) => ({ ...l, id: `${l.id}#${++seq.current}` })))
  }, [play])
  const choose = useCallback((_label: string, index: number) => {
    if (!waiting || !lines) return
    const a = answer(latest.current.steps, waiting, index)
    if (!a) return
    // Tin đang chờ: bỏ các nút (khách đã chọn), giữ chữ.
    const kept = lines.map((l, i) => (i === lines.length - 1 && l.kind === "page" ? { ...l, buttons: undefined } : l))
    void play(a.next, [...kept, { ...a.line, id: `u#${++seq.current}` }])
  }, [lines, waiting, play])
  const stop = useCallback(() => {
    token.current++
    setLines(null)
    setWaiting(null)
  }, [])
  return { lines, waiting, start, choose, stop, running: lines !== null }
}

interface Draft {
  name: string
  trigger: FlowTrigger
  keywords: string
  linkId: string
  steps: FlowStep[]
}
const draftOf = (f: MessageFlow | null): Draft => ({
  name: f?.name ?? "",
  trigger: f?.trigger ?? "keyword",
  keywords: (f?.keywords ?? []).join(", "),
  linkId: f?.chat_link_id ? String(f.chat_link_id) : "",
  steps: f?.steps ?? [{ id: "s1", text: "" }],
})
/** Bước dạng chuẩn (thứ tự khoá cố định, bỏ trường rỗng) để so «bước có đổi không» không lệ thuộc thứ tự khoá máy chủ trả. */
export function canonSteps(steps: readonly FlowStep[]): string {
  return JSON.stringify(steps.map((s) => [
    s.id,
    s.text,
    s.wait_minutes || 0,
    (s.buttons ?? []).map((b) => [b.title, b.next ?? null]),
    s.ask ?? null,
    s.next === undefined ? "__auto" : s.next,
  ]))
}
const canonDraft = (d: Draft) => JSON.stringify({ ...d, steps: canonSteps(d.steps) })
const kwList = (s: string) => s.split(",").map((k) => k.trim()).filter(Boolean)

/** Nút «+» giữa các bước: chọn loại bước rồi chèn ngay sau. */
function AddStep({ after, disabled, onAdd }: { after: number; disabled: boolean; onAdd: (kind: "text" | "ask" | "buttons" | "wait") => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={disabled} render={<button type="button" aria-label={after < 0 ? "Thêm bước đầu tiên" : `Thêm bước sau bước ${after + 1}`}
        className="mx-auto flex size-8 items-center justify-center rounded-full border border-dashed border-ax-field-border bg-ax-surface text-ax-ink-2 outline-none hover:bg-ax-hover focus-visible:shadow-[var(--ax-focus-ring)] disabled:opacity-40 max-sm:size-11" />}>
        <Plus className="size-4" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="w-60">
        <DropdownMenuItem onClick={() => onAdd("text")}>Gửi tin</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAdd("ask")}>Hỏi &amp; chờ trả lời</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAdd("buttons")}>Nút cho khách chọn</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAdd("wait")}>Chờ thời gian rồi gửi</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function StepRow({ s, i, steps, selected, onSelect, onEdit }: { s: FlowStep; i: number; steps: FlowStep[]; selected: boolean; onSelect: () => void; onEdit: () => void }) {
  const where = (id: string | null) => {
    if (!id) return "kết thúc"
    const k = steps.findIndex((x) => x.id === id)
    return k < 0 ? "bước đã xoá" : `bước ${k + 1}`
  }
  return (
    <div data-testid="flow-step-row" className={cn("rounded-[var(--ax-radius-card)] border bg-ax-surface shadow-ax-card", selected ? "border-ax-primary" : "border-ax-line")}>
      <div className="flex items-start gap-2 p-2">
        <button type="button" onClick={onSelect} aria-pressed={selected} className="flex min-w-0 flex-1 items-start gap-3 rounded-[10px] p-1.5 text-left outline-none focus-visible:shadow-[var(--ax-focus-ring)]">
          <span className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold", selected ? "bg-ax-primary text-white" : "bg-ax-sunken text-ax-ink-2")}>{i + 1}</span>
          <span className="min-w-0">
            <b className="block text-sm font-semibold text-ax-ink">{stepTitle(s)}</b>
            <span className="line-clamp-1 text-sm text-ax-ink-2">«{s.text || "chưa có nội dung"}»</span>
          </span>
        </button>
        <Button type="button" size="sm" variant="ghost" onClick={onEdit} aria-label={`Sửa bước ${i + 1}`} className="max-sm:h-11"><Pencil className="size-4" />Sửa</Button>
      </div>
      {s.buttons?.length ? (
        <ul className="space-y-0.5 border-t border-ax-divider px-4 py-2 text-xs text-ax-ink-2">
          {s.buttons.map((b, j) => <li key={j}>Nút «{b.title || "…"}» → {where(b.next)}</li>)}
        </ul>
      ) : s.next !== undefined ? (
        <p className="border-t border-ax-divider px-4 py-2 text-xs text-ax-ink-2">Xong bước này → {where(s.next)}</p>
      ) : null}
    </div>
  )
}

function FlowEditor({ flow, page, flows, canCreate, onSelect, onNew, onSaved, runRef, openRuns }: {
  flow: MessageFlow | null
  page: FacebookPageView
  flows: MessageFlow[]
  onSelect: (id: number) => void
  onNew: () => void
  onSaved: (id: number) => void
  runRef: React.MutableRefObject<(() => void) | null>
  openRuns?: boolean
  canCreate: boolean
}) {
  const m = useMessageFlowMutations()
  const links = useChatLinks(true)
  const [d, setD] = useState<Draft>(() => draftOf(flow))
  const [sel, setSel] = useState<string | null>(d.steps[0]?.id ?? null)
  const [editStep, setEditStep] = useState<string | null>(flow ? null : d.steps[0]?.id ?? null)
  const [view, setView] = useState<"buoc" | "xem">("buoc")
  const [showRuns, setShowRuns] = useState(!!openRuns)
  const [del, setDel] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))
  const pageLinks = (links.data ?? []).filter((l) => l.page_id === page.page_id)
  const linkName = pageLinks.find((l) => String(l.id) === d.linkId)?.name ?? null
  const kw = kwList(d.keywords)
  const opener = useMemo(() => openerLines(d.trigger, kw, linkName), [d.trigger, d.keywords, linkName]) // eslint-disable-line react-hooks/exhaustive-deps
  const sim = useFlowSimulator(d.steps, opener)
  const original = useMemo(() => draftOf(flow), [flow])
  // Bản trên máy chủ đổi (trợ lý AI sửa, người khác sửa): bản nháp đang sạch ⇒ nạp bản mới; đang sửa dở ⇒ báo, không ghi đè.
  const base = useRef(original)
  const [stale, setStale] = useState(false)
  const originalKey = canonDraft(original)
  useEffect(() => {
    if (originalKey === canonDraft(base.current)) return
    if (canonDraft(d) === canonDraft(base.current)) { setD(original); setStale(false) }
    else setStale(true)
    base.current = original
  }, [originalKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const stepsChanged = canonSteps(original.steps) !== canonSteps(d.steps)
  const dirty = !flow || stepsChanged || JSON.stringify({ ...original, steps: 0 }) !== JSON.stringify({ ...d, steps: 0 })
  const bodyRef = useRef<HTMLDivElement>(null)

  // Đổi bước khi đang chạy thử ⇒ dừng lượt thử (định nghĩa đã khác).
  const stopSim = sim.stop
  useEffect(() => { stopSim() }, [d.steps, stopSim])
  // Bấm bước ⇒ khung cuộn tới tin tô sáng.
  useEffect(() => {
    if (sim.running) return
    bodyRef.current?.querySelector(".is-hl")?.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" })
  }, [sel, sim.running])

  const startRun = useCallback(() => {
    setEditStep(null)
    setView("xem")
    sim.start()
  }, [sim])
  useEffect(() => {
    runRef.current = startRun
    return () => { runRef.current = null }
  }, [runRef, startRun])

  const staticLines = useMemo(
    () => [...opener, ...previewPath(d.steps, sel)].map((l) => (l.kind === "page" && l.id === sel ? { ...l, highlight: true } : l)),
    [opener, d.steps, sel],
  )

  const setStep = (i: number, s: FlowStep) => set({ steps: d.steps.map((x, k) => (k === i ? s : x)) })
  const move = (i: number, dir: -1 | 1) => {
    const next = [...d.steps]
    ;[next[i], next[i + dir]] = [next[i + dir], next[i]]
    set({ steps: next })
  }
  const removeStep = (i: number) => {
    const gone = d.steps[i].id
    // Nút / «đi tới» đang trỏ bước bị xoá ⇒ đổi thành kết thúc.
    const steps = d.steps
      .filter((_x, k) => k !== i)
      .map((s) => ({
        ...s,
        ...(s.next === gone ? { next: null } : {}),
        ...(s.buttons ? { buttons: s.buttons.map((b) => (b.next === gone ? { ...b, next: null } : b)) } : {}),
      }))
    set({ steps })
    setEditStep(null)
    setSel(steps[Math.max(0, i - 1)]?.id ?? null)
  }
  const addStep = (after: number, kind: "text" | "ask" | "buttons" | "wait") => {
    const id = newStepId(d.steps)
    const s: FlowStep =
      kind === "ask" ? { id, text: "Cho shop xin số điện thoại để tiện liên hệ nha", ask: "phone" }
        : kind === "buttons" ? { id, text: "", buttons: [{ title: "", next: null }] }
          : kind === "wait" ? { id, text: "", wait_minutes: 60 }
            : { id, text: "" }
    const steps = [...d.steps.slice(0, after + 1), s, ...d.steps.slice(after + 1)]
    set({ steps })
    setSel(id)
    setEditStep(id)
    setView("xem")
  }

  const save = (force = false) => {
    const problem = flowProblem(d.name, d.trigger, kw, d.linkId, d.steps) ?? checkSteps(d.steps)
    if (problem) return void toast.error(problem)
    if (flow && stepsChanged && flow.running > 0 && !force) return setConfirmStop(true)
    const body = {
      name: d.name.trim(),
      trigger: d.trigger,
      keywords: d.trigger === "keyword" ? kw : [],
      chat_link_id: d.trigger === "chat_link" ? Number(d.linkId) : null,
      // Gửi bước chỉ khi đổi: máy chủ dừng các lượt đang dở mỗi lần nhận bước mới.
      ...(!flow || stepsChanged ? { steps: d.steps.map((s) => ({ ...s, text: s.text.trim(), buttons: s.buttons?.map((b) => ({ ...b, title: b.title.trim() })) })) } : {}),
    }
    const done = {
      onSuccess: (f: MessageFlow) => { base.current = draftOf(f); setD(base.current); setStale(false); toast.success(flow ? "Đã lưu — áp dụng cho khách vào từ bây giờ" : "Đã tạo kịch bản — chạy thử rồi bật khi sẵn sàng"); setConfirmStop(false); onSaved(f.id) },
      onError: (e: unknown) => toast.error(apiErrorMessage(e, "Không lưu được")),
    }
    if (flow) m.update.mutate({ id: flow.id, ...body }, done)
    else m.create.mutate({ ...body, page_id: page.page_id }, done)
  }
  const pending = m.create.isPending || m.update.isPending
  const editIdx = editStep ? d.steps.findIndex((s) => s.id === editStep) : -1

  const stepsCol = (
    <section aria-label="Các bước" className={cn("space-y-3", view !== "buoc" && "max-lg:hidden")}>
      <div className="space-y-3 rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-4 shadow-ax-card" data-testid="flow-trigger">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="flow-name">Tên kịch bản</Label>
          <Input id="flow-name" value={d.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} placeholder='vd "Chào khách hỏi học phí"' className="max-sm:h-11" />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <OptionSelect label="Bắt đầu khi" value={d.trigger} onChange={(v) => set({ trigger: v as FlowTrigger })}
            options={(Object.keys(TRIGGER_LABELS) as FlowTrigger[]).map((k) => ({ value: k, label: TRIGGER_LABELS[k] }))} className="h-9 w-[240px] max-sm:h-11 max-sm:w-full" />
          {d.trigger === "chat_link" && (
            <OptionSelect label="Link / QR" value={d.linkId} onChange={(v) => set({ linkId: v })} placeholder={pageLinks.length ? "Chọn link" : "Chưa có link — tạo ở Link & QR"}
              options={pageLinks.map((l) => ({ value: String(l.id), label: l.name }))} className="h-9 w-[220px] max-sm:h-11 max-sm:w-full" />
          )}
        </div>
        {d.trigger === "keyword" && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="flow-keywords">Từ khoá (cách nhau bằng dấu phẩy, không phân biệt dấu)</Label>
            <Input id="flow-keywords" value={d.keywords} onChange={(e) => set({ keywords: e.target.value })} placeholder="học phí, giá, bao nhiêu tiền" className="max-sm:h-11" />
          </div>
        )}
        {d.trigger === "first_message" && <p className="text-xs text-ax-ink-2">Chạy với tin đầu tiên của người lần đầu nhắn Fanpage. Có nhiều kịch bản loại này đang bật thì dùng cái mới nhất.</p>}
        {d.trigger === "chat_link" && <Link href={LINK_ROUTE} className="inline-flex min-h-11 items-center text-sm font-medium text-ax-primary-ink hover:underline">Quản lý link &amp; mã QR mở chat</Link>}
      </div>
      <ol className="space-y-2">
        {d.steps.map((s, i) => (
          <StepRowWithAdd key={s.id}>
            <StepRow s={s} i={i} steps={d.steps} selected={sel === s.id}
              onSelect={() => { setSel(s.id); setEditStep(null); sim.stop(); setView("xem") }}
              onEdit={() => { setSel(s.id); setEditStep(s.id); setView("xem") }} />
            <AddStep after={i} disabled={d.steps.length >= MAX_STEPS} onAdd={(k) => addStep(i, k)} />
          </StepRowWithAdd>
        ))}
      </ol>
      <p className="text-xs text-ax-ink-2">Kịch bản dừng khi hết 24 giờ kể từ tin cuối của khách, hoặc khi nhân viên trả lời.</p>
      {flow && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" aria-expanded={showRuns} onClick={() => setShowRuns((x) => !x)} className="max-sm:h-11"><History className="size-4" /> Lượt chạy</Button>
            <Button size="sm" variant="ghost" className="ml-auto text-ax-danger max-sm:h-11" onClick={() => setDel(true)}><Trash2 className="size-4" />Xoá kịch bản</Button>
          </div>
          {showRuns && <RunsList flowId={flow.id} />}
        </div>
      )}
    </section>
  )

  const aside = (
    <aside aria-label="Xem trước và sửa bước" className={cn("space-y-3 lg:sticky lg:top-4 lg:self-start", view !== "xem" && "max-lg:hidden")}>
      {editIdx >= 0 ? (
        <div className="space-y-3" data-testid="step-panel">
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditStep(null)} className="max-sm:h-11"><ArrowLeft className="size-4" />Xem trước</Button>
          <StepEditor steps={d.steps} index={editIdx} onChange={(x) => setStep(editIdx, x)} onMove={(dir) => move(editIdx, dir)} onRemove={() => removeStep(editIdx)} />
          <div className="flex justify-end"><Button type="button" size="sm" variant="ax-primary" onClick={() => setEditStep(null)} className="max-sm:h-11">Xong</Button></div>
        </div>
      ) : (
        <div className="space-y-2" ref={bodyRef}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-ax-ink-2">Khách sẽ nhận như thế này</span>
            {sim.running ? (
              <Button type="button" size="sm" variant="outline" onClick={sim.stop} className="max-sm:h-11"><Square className="size-3.5" />Dừng thử</Button>
            ) : (
              <Button type="button" size="sm" variant="ax-primary" onClick={startRun} className="max-sm:h-11"><Play className="size-3.5" />Chạy thử từ đầu</Button>
            )}
          </div>
          <PhoneFrame pageName={page.name} lines={sim.lines ?? staticLines} onButton={sim.running && sim.waiting && sim.waiting.kind !== "end" ? sim.choose : undefined}
            footer={sim.running ? "Bấm nút trong khung để trả lời như khách · không gửi cho ai" : `Tên khách mẫu: Lan · chỉ xem thử, không gửi cho ai`} />
        </div>
      )}
    </aside>
  )

  return (
    <div className="space-y-4" data-testid="flow-editor">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-[20px] font-semibold text-ax-ink">{flow ? flow.name : d.name.trim() || "Kịch bản mới"}</h2>
          {flow ? (
            <p className="text-sm text-ax-ink-2"><b className="tabular-nums text-ax-ink">{flow.starts}</b> lượt chạy · <b className="tabular-nums text-ax-ink">{flow.completes}</b> đi hết · <b className="tabular-nums text-ax-ink">{flow.running}</b> đang dở</p>
          ) : (
            <p className="text-sm text-ax-ink-2">Chưa lưu — kịch bản mới tạo đang tắt, chạy thử rồi bật.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {flow && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Switch checked={flow.is_active} disabled={m.update.isPending}
                onCheckedChange={(v) => m.update.mutate({ id: flow.id, is_active: v === true }, { onError: (e) => toast.error(apiErrorMessage(e, "Không đổi được")) })}
                aria-label={`Bật kịch bản ${flow.name}`} />
              {flow.is_active ? "Đang bật" : "Đang tắt"}
            </label>
          )}
          <OtherFlows flows={flows} current={flow?.id ?? null} onSelect={onSelect} onNew={onNew} canCreate={canCreate} />
          <Button variant="ax-primary" size="ax" onClick={() => save()} disabled={pending || !dirty || (!flow && !canCreate)} className="max-sm:h-11">
            {pending && <Loader2 className="size-4 animate-spin" />}{flow ? "Lưu thay đổi" : "Tạo kịch bản"}
          </Button>
        </div>
      </div>
      {stale && flow && (
        <p role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-ax-warn-soft px-3 py-2 text-sm text-ax-ink">
          Kịch bản này vừa được sửa ở nơi khác.
          <Button type="button" size="sm" variant="outline" onClick={() => { setD(original); setStale(false) }} className="max-sm:h-11">Tải bản mới (bỏ phần đang sửa)</Button>
        </p>
      )}
      <Segmented className="lg:hidden" label="Chế độ xem" value={view} onChange={setView} options={[{ value: "buoc", label: "Các bước" }, { value: "xem", label: "Xem trước" }]} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        {stepsCol}
        {aside}
      </div>
      {flow && (
        <>
          <ConfirmDialog open={del} onOpenChange={setDel} title="Xoá kịch bản?"
            description={<>Kịch bản <b>{flow.name}</b> và lịch sử lượt chạy sẽ bị xoá; khách đang ở giữa kịch bản sẽ không nhận tin tiếp. Tin đã gửi vẫn nằm trong hộp thư. Muốn tạm dừng thì tắt thay vì xoá.</>}
            confirmLabel="Xoá kịch bản" pending={m.remove.isPending}
            onConfirm={() => m.remove.mutate(flow.id, { onSuccess: () => { toast.success("Đã xoá kịch bản"); setDel(false) }, onError: (e) => toast.error(apiErrorMessage(e, "Không xoá được")) })} />
          <ConfirmDialog open={confirmStop} onOpenChange={setConfirmStop} title="Lưu bước mới?"
            description={<>{flow.running} khách đang ở giữa kịch bản sẽ dừng lại (bước cũ có thể không còn). Khách mới vào sẽ đi theo bước mới.</>}
            confirmLabel="Lưu và dừng lượt dở" pending={pending} onConfirm={() => save(true)} />
        </>
      )}
    </div>
  )
}

function StepRowWithAdd({ children }: { children: React.ReactNode }) {
  return <li className="space-y-2">{children}</li>
}

/** «Kịch bản khác»: danh sách kịch bản của Fanpage (tên + Bật/Tắt) và «Kịch bản mới». */
function OtherFlows({ flows, current, onSelect, onNew, canCreate }: { flows: MessageFlow[]; current: number | null; onSelect: (id: number) => void; onNew: () => void; canCreate: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="ax" className="max-sm:h-11" />}>
        Kịch bản khác<ChevronDown className="size-4 opacity-70" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-1.5">
        {flows.map((f) => (
          <DropdownMenuItem key={f.id} onClick={() => onSelect(f.id)} aria-current={f.id === current ? "true" : undefined} className={cn("gap-2 p-2", f.id === current && "bg-ax-primary-soft")}>
            <span className={cn("size-2 shrink-0 rounded-full", f.is_active ? "bg-ax-success" : "bg-ax-ink-3")} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-xs text-ax-ink-2">{f.is_active ? "Bật" : "Tắt"}</span>
          </DropdownMenuItem>
        ))}
        {flows.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem disabled={!canCreate} render={<Link href={`${MAU_ROUTE}?loai=kb`} />} className="gap-2 p-2"><LayoutTemplate className="size-4" />Kịch bản mới từ thư viện mẫu</DropdownMenuItem>
        <DropdownMenuItem disabled={!canCreate} onClick={onNew} className="gap-2 p-2"><Pencil className="size-4" />Kịch bản mới, tự tạo từ đầu</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const NO_FLOWS: MessageFlow[] = []

/** Kịch bản chỉ đọc (Fanpage đã gỡ / chưa chọn Page): vẫn tắt và xoá được. */
function ReadOnlyFlows({ flows, title }: { flows: MessageFlow[]; title: string }) {
  const m = useMessageFlowMutations()
  const [del, setDel] = useState<MessageFlow | null>(null)
  return (
    <section aria-label={title} className="space-y-2 rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-4 shadow-ax-card" data-testid="flows-readonly">
      <h3 className="text-sm font-semibold text-ax-ink">{title}</h3>
      <ul className="divide-y divide-ax-divider">
        {flows.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center gap-3 py-2">
            <span className="min-w-0 flex-1">
              <b className="block truncate text-sm text-ax-ink">{f.name}</b>
              <span className="text-xs text-ax-ink-2">{f.page_name ?? "Fanpage đã gỡ"} · {f.steps.length} bước</span>
            </span>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Switch checked={f.is_active} disabled={m.update.isPending} aria-label={`Bật kịch bản ${f.name}`}
                onCheckedChange={(v) => m.update.mutate({ id: f.id, is_active: v === true }, { onError: (e) => toast.error(apiErrorMessage(e, "Không đổi được")) })} />
              {f.is_active ? "Bật" : "Tắt"}
            </label>
            <Button size="sm" variant="ghost" className="text-ax-danger max-sm:h-11" onClick={() => setDel(f)} aria-label={`Xoá kịch bản ${f.name}`}><Trash2 className="size-4" /></Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title="Xoá kịch bản?" confirmLabel="Xoá kịch bản" pending={m.remove.isPending}
        description={<>Kịch bản <b>{del?.name}</b> và lịch sử lượt chạy sẽ bị xoá. Tin đã gửi vẫn nằm trong hộp thư.</>}
        onConfirm={() => { if (del) m.remove.mutate(del.id, { onSuccess: () => { toast.success("Đã xoá kịch bản"); setDel(null) }, onError: (e) => toast.error(apiErrorMessage(e, "Không xoá được")) }) }} />
    </section>
  )
}

/**
 * Tự động › Kịch bản nhắn tin (thiết kế 12/2026): hai cột Các bước | Điện thoại. Bấm bước ⇒ khung tô sáng tin tương
 * ứng; «Sửa» ⇒ ngăn sửa thay chỗ điện thoại; «Chạy thử từ đầu» phát trong khung (không gửi gì). Điện thoại thật:
 * Segmented «Các bước | Xem trước». Danh sách kịch bản của Fanpage đang chọn nằm trong «Kịch bản khác».
 * `highlight` = kịch bản được trỏ tới (`?kich-ban=`); thuộc Fanpage khác ⇒ `onSwitchPage` đổi Fanpage đang làm việc.
 */
export function FacebookFlows({ page, pages = [], highlight, onSwitchPage }: { page: FacebookPageView | null; pages?: FacebookPageView[]; highlight?: number; onSwitchPage?: (pageId: string) => void }) {
  const flows = useMessageFlows(true)
  const pageId = page?.page_id ?? null
  const mine = useMemo(() => (flows.data ?? NO_FLOWS).filter((f) => f.page_id === pageId), [flows.data, pageId])
  const [picked, setPicked] = useState<number | "new" | null>(highlight ?? null)
  // `?kich-ban=` (kể cả đổi khi màn đang mở): chọn kịch bản đó; thuộc Fanpage khác ⇒ đổi Fanpage đang làm việc.
  const handled = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!highlight || handled.current === highlight || !flows.data) return
    handled.current = highlight
    setPicked(highlight)
    const f = flows.data.find((x) => x.id === highlight)
    if (f && f.page_id !== pageId && pages.some((p) => p.page_id === f.page_id)) onSwitchPage?.(f.page_id)
  }, [highlight, flows.data, pageId, pages, onSwitchPage])
  const usable = pageUsable(page)
  // Kịch bản của Fanpage không còn trong danh sách (hoặc chưa có Page nào): chỉ đọc, vẫn tắt / xoá được.
  const orphans = useMemo(() => (flows.data ?? NO_FLOWS).filter((f) => (page ? !pages.some((p) => p.page_id === f.page_id) : true)), [flows.data, page, pages])
  const lastPage = useRef(pageId)
  useEffect(() => {
    if (lastPage.current !== pageId) {
      const prev = lastPage.current
      lastPage.current = pageId
      if (prev !== null) setPicked((p) => (p !== null && p !== "new" && flows.data?.find((f) => f.id === p)?.page_id === pageId ? p : null))
    }
  }, [pageId, flows.data])
  const current = picked === "new" ? null : mine.find((f) => f.id === picked) ?? mine[0] ?? null
  const runRef = useRef<(() => void) | null>(null)
  const startNew = useCallback(() => setPicked("new"), [])
  const runNow = useCallback(() => runRef.current?.(), [])
  // Có kịch bản đang mở trên màn (để «Chạy thử» không thành nút chết).
  const hasOpen = !!page && !flows.isLoading && (mine.length > 0 || picked === "new")
  const agent = useMemo<ScreenAgentDef>(() => ({
    name: "Kịch bản",
    role: "Dựng và sửa kịch bản chat trên Messenger",
    actions: [
      { label: "Chọn mẫu kịch bản dựng sẵn", hint: "Thư viện mẫu, lọc mẫu kịch bản", href: `${MAU_ROUTE}?loai=kb` },
      ...(hasOpen ? [{ label: "Chạy thử kịch bản đang mở", hint: "Phát trong khung điện thoại, không gửi gì", onClick: runNow }] : []),
      ...(usable ? [{ label: "Tạo kịch bản từ đầu", hint: "Bắt đầu với một bước trống", onClick: startNew }] : []),
      { label: "Tạo link / mã QR mở chat", hint: "Khách quét mã là vào kịch bản", href: LINK_ROUTE },
    ],
    asks: [
      "Thêm bước hỏi ngày nhận hàng trước khi xin số điện thoại trong kịch bản đang mở",
      "Khách bấm «Gặp nhân viên» thì gửi tin báo nhân viên trả lời ngay rồi kết thúc kịch bản",
      "Viết lại các tin trong kịch bản đang mở cho thân thiện, ngắn gọn hơn",
    ],
    can: ["Thêm, sửa, sắp lại bước và nút rẽ nhánh", "Viết tin theo giọng shop", "Hỏi và lưu SĐT, email, ghi chú vào hồ sơ khách", "Chờ tối đa 23 giờ rồi gửi tiếp"],
    limits: ["Không bật kịch bản thay bạn — bạn bấm «Bật»", "Không gửi tin ngoài 24 giờ kể từ tin cuối của khách", "Tối đa 20 bước, 10 nút mỗi bước, chữ trên nút ≤20 ký tự"],
  }), [runNow, startNew, hasOpen, usable])
  useScreenAgent(agent)

  if (flows.isLoading) return <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Đang tải" />
  if (flows.isError) return <p className="text-sm text-destructive">Không tải được danh sách kịch bản.</p>
  const readOnly = orphans.length > 0 && <ReadOnlyFlows flows={orphans} title={page ? "Kịch bản của Fanpage đã gỡ" : "Kịch bản đã có"} />
  if (!page) return <div className="space-y-4"><PageLockNote page={null} what="dựng kịch bản" />{readOnly}</div>
  const lock = !usable && <PageLockNote page={page} what="tạo kịch bản mới" />
  if (!mine.length && picked !== "new") {
    return (
      <div className="space-y-4">
        <p className="text-sm text-ax-ink-2">Khách nhắn Fanpage → Fanpage trả lời theo các bước có sẵn: chào, nút cho khách chọn, xin SĐT hoặc email rồi lưu vào khách hàng.</p>
        {lock}
        <MauEmpty loai="kb" title="Chưa có kịch bản nhắn tin nào" onScratch={startNew} disabled={!usable} />
        {readOnly}
      </div>
    )
  }
  return (
    <div className="space-y-4">
      {lock}
      <FlowEditor key={`${pageId}-${current?.id ?? "new"}`} flow={current} page={page} flows={mine} canCreate={usable}
        onSelect={setPicked} onNew={startNew} onSaved={setPicked} runRef={runRef} openRuns={!!highlight && current?.id === highlight} />
      {readOnly}
    </div>
  )
}
