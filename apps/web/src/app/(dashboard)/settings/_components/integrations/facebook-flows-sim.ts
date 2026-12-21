import type { PhoneLine } from "@/components/fb/phone-frame"
import type { FlowAsk, FlowButton, FlowStep, FlowTrigger } from "./use-facebook"

/**
 * Chạy thử kịch bản NGAY TRÊN TRÌNH DUYỆT, từ định nghĩa kịch bản — không gọi máy chủ, không gửi gì. Đi đúng luật của
 * máy chủ: bước có `next` thì đi tới đó (`null` = kết thúc), không có thì đi bước kế trong danh sách; bước có nút hoặc
 * câu hỏi thì dừng chờ khách; một lượt tự gửi tối đa 10 tin liên tiếp.
 */
export const SAMPLE_NAME = "Lan"
export const ASK_SAMPLE: Record<FlowAsk, string> = { phone: "0909 123 456", email: "lan@gmail.com", note: "Thứ Bảy nha shop" }
export const MAX_STEPS = 20
export const MAX_BUTTONS = 10
export const MAX_BUTTON_TITLE = 20
export const MAX_WAIT_MINUTES = 23 * 60
const MAX_SENDS_PER_PASS = 10

export const fillName = (text: string, name = SAMPLE_NAME) => text.replace(/\{\s*ten\s*\}/gi, name)

/** «30 phút», «2 giờ», «1 giờ 30 phút». */
export function waitLabel(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (!h) return `${m} phút`
  return m ? `${h} giờ ${m} phút` : `${h} giờ`
}

/** Bước đi tiếp sau một bước tự gửi (không nút, không hỏi): `next` ghi rõ thắng, không có thì bước kế. */
export function nextAfter(steps: readonly FlowStep[], step: FlowStep): string | null {
  if (step.next !== undefined) return step.next
  const i = steps.findIndex((s) => s.id === step.id)
  return steps[i + 1]?.id ?? null
}

export type SimWaiting =
  | { kind: "buttons"; stepId: string; buttons: readonly FlowButton[] }
  | { kind: "ask"; stepId: string; ask: FlowAsk }
  | { kind: "end"; reason: string }

/** Lựa chọn của khách hiện trên tin đang chờ: chữ trên nút, hoặc câu trả lời mẫu (bấm để điền nhanh). */
export function choicesOf(w: SimWaiting): string[] {
  if (w.kind === "buttons") return w.buttons.map((b) => b.title || "…")
  if (w.kind === "ask") return [ASK_SAMPLE[w.ask]]
  return []
}

function pageLine(s: FlowStep, name: string): PhoneLine {
  return { kind: "page", id: s.id, text: fillName(s.text, name) }
}

/** Đi từ một bước tới khi phải chờ khách hoặc hết kịch bản. Dòng của bước đang chờ có sẵn các lựa chọn. */
export function runFrom(steps: readonly FlowStep[], startId: string | null, name = SAMPLE_NAME): { lines: PhoneLine[]; waiting: SimWaiting } {
  const lines: PhoneLine[] = []
  let cur = startId
  let sent = 0
  for (let guard = 0; guard < 200; guard++) {
    const step = cur === null ? undefined : steps.find((s) => s.id === cur)
    if (!step) return { lines, waiting: { kind: "end", reason: "Hết kịch bản — nhân viên trả lời tiếp trong Hộp thư" } }
    if (sent >= MAX_SENDS_PER_PASS) return { lines, waiting: { kind: "end", reason: "Dừng: quá nhiều tin gửi liên tiếp" } }
    if (step.wait_minutes) {
      lines.push({ kind: "note", id: `w-${step.id}-${lines.length}`, text: `${waitLabel(step.wait_minutes)} sau…` })
      // Máy chủ: bước có chờ kết thúc lượt gửi; lượt sau (khi tới giờ) đếm lại từ đầu.
      sent = 0
    }
    if (step.buttons?.length) {
      const waiting: SimWaiting = { kind: "buttons", stepId: step.id, buttons: step.buttons }
      lines.push({ ...pageLine(step, name), buttons: choicesOf(waiting) } as PhoneLine)
      return { lines, waiting }
    }
    if (step.ask) {
      const waiting: SimWaiting = { kind: "ask", stepId: step.id, ask: step.ask }
      lines.push({ ...pageLine(step, name), buttons: choicesOf(waiting) } as PhoneLine)
      return { lines, waiting }
    }
    lines.push(pageLine(step, name))
    cur = nextAfter(steps, step)
    sent++
  }
  return { lines, waiting: { kind: "end", reason: "Dừng: quá nhiều tin gửi liên tiếp" } }
}

/** Khách chọn lựa chọn thứ `index` trên tin đang chờ (theo vị trí — chữ trên hai nút có thể trùng) ⇒ dòng của khách + bước đi tiếp (null = kết thúc). */
export function answer(steps: readonly FlowStep[], waiting: SimWaiting, index: number): { line: PhoneLine; next: string | null } | null {
  if (waiting.kind === "end") return null
  const step = steps.find((s) => s.id === waiting.stepId)
  if (!step) return null
  if (waiting.kind === "buttons") {
    const b = waiting.buttons[index]
    if (!b) return null
    return { line: { kind: "user", text: b.title }, next: b.next }
  }
  if (index !== 0) return null
  return { line: { kind: "user", text: ASK_SAMPLE[waiting.ask] }, next: nextAfter(steps, step) }
}

/** Dòng mở đầu theo cách bắt đầu kịch bản. */
export function openerLines(trigger: FlowTrigger, keywords: readonly string[], linkName?: string | null): PhoneLine[] {
  if (trigger === "keyword") return [{ kind: "note", id: "start", text: "Khách nhắn tin cho Fanpage" }, { kind: "user", id: "start-u", text: keywords[0] || "…" }]
  if (trigger === "chat_link") return [{ kind: "note", id: "start", text: `Khách bấm link / quét QR${linkName ? ` «${linkName}»` : ""}` }]
  return [{ kind: "note", id: "start", text: "Khách nhắn Fanpage lần đầu" }, { kind: "user", id: "start-u", text: "Shop ơi" }]
}

type Edge = { to: string; choice: string | null }

/** Các nhánh đi ra từ một bước (kèm chữ khách chọn). */
function edgesOf(steps: readonly FlowStep[], s: FlowStep): Edge[] {
  if (s.buttons?.length) return s.buttons.filter((b) => b.next).map((b) => ({ to: b.next as string, choice: b.title }))
  const n = nextAfter(steps, s)
  if (!n) return []
  return [{ to: n, choice: s.ask ? ASK_SAMPLE[s.ask] : null }]
}

/**
 * Xem tĩnh: một đường đi từ bước đầu. Có `target` ⇒ đường NGẮN NHẤT tới bước đó (để tô sáng đúng tin); không có ⇒ đi
 * theo lựa chọn đầu tiên tới hết. Bước không tới được ⇒ ghi chú «khách sẽ không tới bước này».
 */
export function previewPath(steps: readonly FlowStep[], target?: string | null, name = SAMPLE_NAME): PhoneLine[] {
  if (!steps.length) return []
  const byId = new Map(steps.map((s) => [s.id, s]))
  let path: Array<{ id: string; choice: string | null }> = []
  const start = steps[0].id
  if (target && byId.has(target)) {
    const prev = new Map<string, { from: string; choice: string | null } | null>([[start, null]])
    const queue = [start]
    while (queue.length) {
      const id = queue.shift() as string
      if (id === target) break
      for (const e of edgesOf(steps, byId.get(id) as FlowStep)) {
        if (!byId.has(e.to) || prev.has(e.to)) continue
        prev.set(e.to, { from: id, choice: e.choice })
        queue.push(e.to)
      }
    }
    if (prev.has(target)) {
      const rev: Array<{ id: string; choice: string | null }> = []
      let cur: string | null = target
      let choice: string | null = null
      while (cur) {
        rev.push({ id: cur, choice })
        const p = prev.get(cur)
        choice = p?.choice ?? null
        cur = p?.from ?? null
      }
      path = rev.reverse()
    }
  }
  if (!path.length) {
    const seen = new Set<string>()
    let cur: string | null = start
    while (cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      const e: Edge | undefined = edgesOf(steps, byId.get(cur) as FlowStep)[0]
      path.push({ id: cur, choice: e?.choice ?? null })
      cur = e?.to ?? null
    }
  }
  const lines: PhoneLine[] = []
  path.forEach((p, i) => {
    const s = byId.get(p.id) as FlowStep
    if (s.wait_minutes) lines.push({ kind: "note", id: `w-${s.id}`, text: `${waitLabel(s.wait_minutes)} sau…` })
    const buttons = s.buttons?.length ? s.buttons.map((b) => b.title || "…") : s.ask ? [ASK_SAMPLE[s.ask]] : undefined
    lines.push({ kind: "page", id: s.id, text: fillName(s.text, name), ...(buttons ? { buttons } : {}) })
    // Lựa chọn của khách để đi sang bước kế trên đường (bước cuối: không vẽ).
    const isLast = i === path.length - 1
    const choice = isLast ? null : p.choice
    if (choice) lines.push({ kind: "user", id: `u-${s.id}`, text: choice })
  })
  if (target && byId.has(target) && !path.some((p) => p.id === target)) {
    const s = byId.get(target) as FlowStep
    lines.push({ kind: "note", id: "unreachable", text: "Khách sẽ không tới bước này — chưa có bước hay nút nào dẫn tới" })
    lines.push({ kind: "page", id: s.id, text: fillName(s.text, name) })
  }
  return lines
}

/** Kiểm như máy chủ (giới hạn bước, nút, thời gian chờ, bước đi tới, vòng tự gửi). Trả câu lỗi đầu tiên hoặc null. */
export function checkSteps(steps: readonly FlowStep[]): string | null {
  if (!steps.length) return "Kịch bản cần ít nhất một bước"
  if (steps.length > MAX_STEPS) return `Kịch bản tối đa ${MAX_STEPS} bước`
  const ids = new Set<string>()
  for (const [i, s] of steps.entries()) {
    const n = i + 1
    if (ids.has(s.id)) return `Bước ${n}: mã bước bị trùng`
    ids.add(s.id)
    if (!s.text.trim()) return `Bước ${n}: chưa có nội dung tin`
    if (s.text.length > 2000) return `Bước ${n}: tin tối đa 2000 ký tự`
    const w = s.wait_minutes ?? 0
    if (!Number.isInteger(w) || w < 0 || w > MAX_WAIT_MINUTES) return `Bước ${n}: thời gian chờ từ 0 đến 23 giờ`
    if ((s.buttons?.length ?? 0) > MAX_BUTTONS) return `Bước ${n}: tối đa ${MAX_BUTTONS} nút`
    for (const b of s.buttons ?? []) {
      if (!b.title.trim()) return `Bước ${n}: có nút chưa đặt chữ`
      if (b.title.trim().length > MAX_BUTTON_TITLE) return `Bước ${n}: chữ trên nút tối đa ${MAX_BUTTON_TITLE} ký tự`
    }
  }
  for (const [i, s] of steps.entries()) {
    const targets = [s.next ?? null, ...(s.buttons ?? []).map((b) => b.next)].filter((x): x is string => !!x)
    if (targets.some((t) => !ids.has(t))) return `Bước ${i + 1}: đi tới một bước không còn trong kịch bản`
  }
  const byId = new Map(steps.map((s) => [s.id, s]))
  for (const start of steps) {
    const seen = new Set<string>()
    let cur: FlowStep | undefined = start
    while (cur && !cur.buttons?.length && !cur.ask) {
      if (seen.has(cur.id)) return "Các bước tự gửi nối thành vòng — thêm nút, câu hỏi hoặc cho một bước kết thúc"
      seen.add(cur.id)
      const nx = nextAfter(steps, cur)
      cur = nx ? byId.get(nx) : undefined
    }
  }
  return null
}
