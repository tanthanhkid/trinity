import { addDays, dayOf } from "@/lib/custom-objects/calendar"
import type { SocialAccount, SocialPost } from "@/hooks/use-social"

/**
 * Lịch đăng bài theo Fanpage đang chọn (thiết kế 12/2026) — phần tính thuần, không gọi API.
 * Kênh đăng bài Facebook (`social_accounts`) khớp Fanpage qua `external_id` = `page_id`.
 */

/** Mốc đặt bài lên lịch: bài hẹn giờ theo giờ hẹn, bài đăng ngay theo giờ tạo (khớp bộ lọc phía máy chủ). */
export const postWhen = (p: Pick<SocialPost, "scheduled_at" | "created_at">): string => p.scheduled_at ?? p.created_at

/** Kênh đăng bài (chưa gỡ) của một Fanpage. */
export function accountsForPage(accounts: readonly SocialAccount[], pageId: string): SocialAccount[] {
  return accounts.filter((a) => a.network === "facebook" && !a.removed && a.external_id === pageId)
}

/** `null` = không lọc (chưa biết Fanpage đang chọn). */
export type AccountScope = ReadonlySet<number> | null

/** Bài có ít nhất một lượt đăng lên kênh trong phạm vi. */
export function postsInScope(posts: readonly SocialPost[], scope: AccountScope): SocialPost[] {
  if (!scope) return [...posts]
  return posts.filter((p) => p.targets.some((t) => scope.has(t.account_id)))
}

export type RowStatus = "scheduled" | "publishing" | "published" | "failed" | "cancelled" | "partial"

export const ROW_STATUS_LABEL: Record<RowStatus, string> = {
  scheduled: "Đã lên lịch",
  publishing: "Đang đăng",
  published: "Đã đăng",
  partial: "Đăng một phần",
  failed: "Lỗi",
  cancelled: "Đã huỷ",
}

/**
 * Trạng thái một dòng: theo lượt đăng lên Fanpage đang chọn (bài đăng nhiều Page mà lỗi ở Page khác thì ở Page này vẫn
 * «Đã đăng»). Không lọc ⇒ trạng thái chung của bài.
 */
export function rowStatus(p: Pick<SocialPost, "status" | "targets">, scope: AccountScope): RowStatus {
  if (!scope) return p.status
  const mine = p.targets.filter((t) => scope.has(t.account_id))
  if (mine.length === 0) return p.status
  const live = mine.filter((t) => t.status !== "cancelled")
  if (live.length === 0) return "cancelled"
  if (live.some((t) => t.status === "failed")) return live.some((t) => t.status === "published") ? "partial" : "failed"
  if (live.some((t) => t.status === "publishing")) return "publishing"
  if (live.every((t) => t.status === "published")) return "published"
  return "scheduled"
}

export interface DaySection {
  key: "today" | "tomorrow" | "week"
  title: string
  /** Ngày của nhóm (nhóm «Tuần này» không có — mỗi dòng ghi ngày riêng). */
  day?: string
  posts: SocialPost[]
}

const WEEKDAY_LONG = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"]
const WEEKDAY_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"]
const weekday = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay()
const ddmm = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`

/** "Thứ Tư 02/12". */
export const longDay = (ymd: string) => `${WEEKDAY_LONG[weekday(ymd)]} ${ddmm(ymd)}`
/** "T6 04/12". */
export const shortDay = (ymd: string) => `${WEEKDAY_SHORT[weekday(ymd)]} ${ddmm(ymd)}`

const byWhen = (a: SocialPost, b: SocialPost) => postWhen(a).localeCompare(postWhen(b))

/**
 * Danh sách theo ngày (giờ Việt Nam): Hôm nay · Ngày mai · Tuần này (5 ngày kế tiếp). Bài đã huỷ (trên Page này) không hiện. Nhóm trống
 * vẫn trả về để màn quyết định ẩn.
 */
export function groupUpcoming(posts: readonly SocialPost[], today: string, scope: AccountScope = null): DaySection[] {
  const tomorrow = addDays(today, 1)
  const weekEnd = addDays(today, 6)
  const out: DaySection[] = [
    { key: "today", title: `Hôm nay · ${longDay(today)}`, day: today, posts: [] },
    { key: "tomorrow", title: `Ngày mai · ${longDay(tomorrow)}`, day: tomorrow, posts: [] },
    { key: "week", title: "Tuần này", posts: [] },
  ]
  for (const p of [...posts].sort(byWhen)) {
    if (p.status === "cancelled" || rowStatus(p, scope) === "cancelled") continue
    const d = dayOf(postWhen(p), "datetime")
    if (!d) continue
    if (d === today) out[0].posts.push(p)
    else if (d === tomorrow) out[1].posts.push(p)
    else if (d > tomorrow && d <= weekEnd) out[2].posts.push(p)
  }
  return out
}

/** Bài lỗi trên Fanpage này trước hôm nay (để thử lại) — mới nhất trước. */
export function failedBefore(posts: readonly SocialPost[], today: string, scope: AccountScope): SocialPost[] {
  return posts
    .filter((p) => {
      const d = dayOf(postWhen(p), "datetime")
      const s = rowStatus(p, scope)
      return d !== null && d < today && (s === "failed" || s === "partial")
    })
    .sort((a, b) => byWhen(b, a))
}

/** Số bài (chưa huỷ) mỗi ngày + ngày có bài lỗi — cho lịch tháng chỉ chấm + số. */
export function countByDay(posts: readonly SocialPost[], scope: AccountScope): Map<string, { n: number; failed: boolean }> {
  const m = new Map<string, { n: number; failed: boolean }>()
  for (const p of posts) {
    if (p.status === "cancelled") continue
    const d = dayOf(postWhen(p), "datetime")
    if (!d) continue
    const s = rowStatus(p, scope)
    if (s === "cancelled") continue
    const cur = m.get(d) ?? { n: 0, failed: false }
    m.set(d, { n: cur.n + 1, failed: cur.failed || s === "failed" || s === "partial" })
  }
  return m
}

/** Bài (chưa huỷ) trong một ngày, theo giờ. */
export function postsOnDay(posts: readonly SocialPost[], day: string, scope: AccountScope = null): SocialPost[] {
  return posts.filter((p) => p.status !== "cancelled" && rowStatus(p, scope) !== "cancelled" && dayOf(postWhen(p), "datetime") === day).sort(byWhen)
}

/** Dòng đầu của bài (bỏ dòng trống) — hiện một dòng trong danh sách. */
export function firstLine(content: string): string {
  return content.split("\n").map((l) => l.trim()).find(Boolean) ?? ""
}
