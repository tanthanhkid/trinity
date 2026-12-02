import type { PhoneLine } from "@/components/fb/phone-frame"
import type { CommentRuleInput, FlowInput } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { checkSteps, fillName, openerLines, previewPath } from "@/app/(dashboard)/settings/_components/integrations/facebook-flows-sim"
import type { SocialDraftBody } from "@/hooks/use-social"
import { draftTime, fill, type Mau, type MauBinhLuan, type MauKichBan, type MauLichDang, type MauValues } from "./mau-data"

/** Dựng thân gửi máy chủ từ mẫu + giá trị đã điền; kiểm đúng giới hạn của máy chủ trước khi gửi. */
const MAX_TEXT = 2000
const MAX_WORDS = 30
const MAX_PUBLIC_REPLIES = 10

/** Luật bình luận mới từ mẫu: gắn Page đang chọn, CHẠY THỬ (chưa gửi gì lên Facebook), mọi bài. */
export function buildComment(m: MauBinhLuan, v: MauValues, pageId: string): CommentRuleInput {
  return { ...m.rule(v), page_id: pageId, post_id: null, mode: "test", is_active: true }
}

export function commentProblem(r: Pick<CommentRuleInput, "name" | "keywords" | "exclude_keywords" | "public_replies" | "private_reply" | "hide_if_phone">): string | null {
  if (!r.name.trim()) return "Đặt tên cho luật"
  if (r.keywords.length > MAX_WORDS || r.exclude_keywords.length > MAX_WORDS) return `Tối đa ${MAX_WORDS} từ khoá`
  if (r.public_replies.length > MAX_PUBLIC_REPLIES) return `Tối đa ${MAX_PUBLIC_REPLIES} câu trả lời công khai`
  if ([...r.public_replies, r.private_reply ?? ""].some((t) => t.length > MAX_TEXT)) return `Mỗi câu tối đa ${MAX_TEXT} ký tự`
  if (!r.public_replies.length && !r.private_reply && !r.hide_if_phone) return "Luật cần ít nhất một việc: trả lời công khai, nhắn riêng hoặc ẩn bình luận có số điện thoại."
  return null
}

/** Kịch bản mới từ mẫu: Page đang chọn, TẮT (bật khi đã xem lại). */
export function buildFlow(m: MauKichBan, v: MauValues, pageId: string): FlowInput & ReturnType<MauKichBan["flow"]> {
  const f = m.flow(v)
  return { ...f, page_id: pageId, chat_link_id: null, is_active: false }
}

export function flowInputProblem(f: { name: string; trigger: string; keywords: string[]; steps: NonNullable<FlowInput["steps"]> }): string | null {
  if (!f.name.trim()) return "Đặt tên cho kịch bản"
  if (f.trigger === "keyword" && !f.keywords.length) return "Nhập ít nhất một từ khoá"
  if (f.keywords.length > MAX_WORDS) return `Tối đa ${MAX_WORDS} từ khoá`
  return checkSteps(f.steps)
}

/** Bài nháp từ mẫu lịch đăng — chỉ là nháp, không đăng. */
export function buildDrafts(m: MauLichDang, v: MauValues, now: Date): SocialDraftBody[] {
  return m.posts(v).map((p) => ({ title: fill(p.title, v).slice(0, 120), content: fill(p.content, v), scheduled_at: draftTime(p.inDays, p.time, now).toISOString() }))
}

const fmtDraft = (iso: string) =>
  new Date(iso).toLocaleString("vi-VN", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })

/** Khung xem trước: khách sẽ thấy gì. */
export function mauPreview(m: Mau, v: MauValues, now: Date): { title: string; lines: PhoneLine[] } {
  if (m.loai === "bl") {
    const r = m.rule(v)
    return {
      title: "Bình luận · tin nhắn riêng",
      lines: [
        { kind: "note", id: "post", text: `Bài viết: «${fill(m.sample.caption, v)}»` },
        { kind: "user", id: "cmt", text: m.sample.comment },
        ...(r.public_replies[0] ? [{ kind: "page" as const, id: "pub", text: fillName(r.public_replies[0]) }] : []),
        { kind: "note", id: "dm", text: "Tin nhắn riêng — chỉ người bình luận thấy" },
        ...(r.private_reply ? [{ kind: "page" as const, id: "pri", text: fillName(r.private_reply) }] : []),
        ...(r.hide_if_phone ? [{ kind: "note" as const, id: "hide", text: "Bình luận có số điện thoại được ẩn, số lưu vào khách hàng" }] : []),
      ],
    }
  }
  if (m.loai === "kb") {
    const f = m.flow(v)
    return { title: "Messenger", lines: [...openerLines(f.trigger, f.keywords), ...previewPath(f.steps)] }
  }
  return {
    title: "Bài trên Fanpage · nháp chờ duyệt",
    lines: buildDrafts(m, v, now).flatMap((d, i) => [
      { kind: "note" as const, id: `d${i}`, text: fmtDraft(d.scheduled_at as string) },
      { kind: "page" as const, id: `p${i}`, text: d.content ?? "" },
    ]),
  }
}
