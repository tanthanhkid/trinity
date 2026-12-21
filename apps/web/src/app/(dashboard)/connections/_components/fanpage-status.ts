import { tokenBad } from "@/app/(dashboard)/settings/_components/integrations/facebook-page-state"
import type { FacebookPageView } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

/**
 * Trạng thái một Fanpage trên màn Kết nối (thiết kế «Chỉ Facebook»): Đang nối / Mất quyền / Sắp hết hạn… — chỉ suy từ
 * trường API thật (`token_status`, hạn token, `subscribed`, `is_active`, `disconnected`). Không thêm vào `FbPageState`
 * (dùng chung với màn chi tiết) — đây là lớp hiển thị riêng của danh sách.
 */
export type FanpageStatus = "lost" | "expiring" | "pending" | "ok" | "off" | "removed"

/** Còn ≤ ngần này ngày tới hạn đăng nhập Facebook ⇒ «Sắp hết hạn» (máy chủ chưa có ngưỡng riêng). */
export const EXPIRING_DAYS = 7

const DAY_MS = 86_400_000

/** Số ngày (làm tròn lên) tới mốc hết hạn gần nhất của token / quyền truy cập dữ liệu; null = không có mốc hoặc đã qua. */
export function daysToExpiry(p: FacebookPageView, now: number): number | null {
  const marks = [p.token_expires_at, p.data_access_expires_at]
    .map((x) => (x ? Date.parse(x) : Number.NaN))
    .filter((t) => Number.isFinite(t) && t > now)
  if (marks.length === 0) return null
  return Math.max(1, Math.ceil((Math.min(...marks) - now) / DAY_MS))
}

export function fanpageStatus(p: FacebookPageView, now: number): FanpageStatus {
  if (p.disconnected) return "removed"
  if (tokenBad(p)) return "lost"
  if (!p.is_active) return "off"
  const d = daysToExpiry(p, now)
  if (d !== null && d <= EXPIRING_DAYS) return "expiring"
  if (!p.subscribed) return "pending"
  return "ok"
}

export const FANPAGE_STATUS_LABEL: Record<FanpageStatus, string> = {
  lost: "Mất quyền",
  expiring: "Sắp hết hạn",
  pending: "Chưa nhận tin",
  ok: "Đang nối",
  off: "Đang tắt",
  removed: "Đã gỡ",
}

export type FanpageTone = "ok" | "warn" | "bad" | "off"

export const FANPAGE_STATUS_TONE: Record<FanpageStatus, FanpageTone> = {
  lost: "bad",
  expiring: "warn",
  pending: "warn",
  ok: "ok",
  off: "off",
  removed: "off",
}

/** Một câu giải thích dưới tên Page. */
export function fanpageNote(p: FacebookPageView, now: number): string {
  switch (fanpageStatus(p, now)) {
    case "lost":
      return p.token_status === "expired"
        ? "Lần đăng nhập Facebook đã hết hạn — tin mới tạm ngừng về Trinity. Khách hàng và hội thoại cũ vẫn giữ."
        : "Facebook đã thu hồi quyền của Trinity (thường do quản trị Fanpage đổi mật khẩu hoặc gỡ quyền). Tin mới tạm ngừng về; dữ liệu cũ vẫn giữ."
    case "expiring": {
      const d = daysToExpiry(p, now) ?? EXPIRING_DAYS
      return `Lần đăng nhập Facebook sắp hết hạn — còn ${d} ngày, sau đó tin sẽ ngừng về. Tin vẫn về bình thường tới lúc đó.`
    }
    case "pending":
      return "Fanpage chưa đăng ký nhận tin về Trinity. Bấm «Kiểm tra lại»; vẫn báo thì nối lại và cấp đủ quyền."
    case "off":
      return "Đang tắt nhận tin — bật lại trong «Cài đặt nhận khách»."
    case "removed":
      return "Đã gỡ khỏi Trinity, không nhận tin mới. Khách hàng và hội thoại cũ vẫn giữ."
    default:
      return "Tin nhắn và bình luận đang về bình thường."
  }
}

export type GrantState = "co" | "mat" | "chua"

export interface FanpageGrant {
  label: string
  state: GrantState
}

/**
 * «Quyền đã cấp» của một Page, chỉ từ tín hiệu thật: Messenger = đã đăng ký nhận tin; Bình luận = máy chủ bật nhận bình luận
 * và Page đã đăng ký; Đăng bài = phần đăng bài của Page đang dùng. Mất quyền ⇒ các quyền đang có chuyển «mất».
 * (Quảng cáo tìm khách không có tín hiệu theo từng Page ⇒ không vẽ.)
 */
export function fanpageGrants(p: FacebookPageView, commentAutomation: boolean): FanpageGrant[] {
  const lost = tokenBad(p)
  const grant = (label: string, has: boolean): FanpageGrant => ({ label, state: lost ? "mat" : has ? "co" : "chua" })
  return [
    grant("Messenger", p.subscribed || lost),
    grant("Bình luận", commentAutomation && (p.subscribed || lost)),
    { label: "Đăng bài", state: p.posting === "on" ? (lost ? "mat" : "co") : "chua" },
  ]
}

const ORDER: Record<FanpageStatus, number> = { lost: 0, expiring: 1, pending: 2, ok: 3, off: 4, removed: 5 }

/** Page cần xử lý lên đầu (mất quyền → sắp hết hạn → chưa nhận tin), Page đã gỡ xuống cuối; cùng nhóm giữ thứ tự tên. */
export function sortFanpages(pages: FacebookPageView[], now: number): FacebookPageView[] {
  return [...pages].sort((a, b) => ORDER[fanpageStatus(a, now)] - ORDER[fanpageStatus(b, now)] || a.name.localeCompare(b.name, "vi"))
}

export type ConnectionsView = { kind: "facebook" } | { kind: "facebook-page"; pageId: number } | { kind: "advanced" }

/**
 * Trang `/connections` mở gì:
 *  - mặc định (không `?muc=`) và người dùng thấy được Fanpage ⇒ quản lý Fanpage Facebook (thiết kế «Chỉ Facebook»);
 *  - `?muc=facebook` hoặc quay về từ OAuth Facebook (`?facebook=…`) ⇒ cũng là quản lý Fanpage; kèm `&page=<id>` ⇒ cài đặt
 *    nhận khách của Page đó;
 *  - mọi `?muc=` khác (ai, webhook-out, nang-cao…) và `?zalo_oa=` ⇒ «Cài đặt nâng cao» (trang Kết nối cũ); Zalo OA đã bỏ khỏi
 *    màn nên link cũ `?muc=zalo-oa` / `?zalo_oa=` chỉ mở tổng quan;
 *  - người không thấy Fanpage (thiếu quyền / tính năng tắt / hệ thống chưa dựng) ⇒ «Cài đặt nâng cao» như trước.
 */
export function connectionsView(params: URLSearchParams, facebookVisible: boolean): ConnectionsView {
  if (!facebookVisible) return { kind: "advanced" }
  const muc = params.get("muc")
  if (muc && muc !== "facebook") return { kind: "advanced" }
  if (!muc && params.get("zalo_oa") !== null) return { kind: "advanced" }
  const page = Number(params.get("page"))
  if (muc === "facebook" && Number.isInteger(page) && page > 0) return { kind: "facebook-page", pageId: page }
  return { kind: "facebook" }
}

/** URL «Cài đặt nâng cao» (tổng quan các kết nối khác). */
export const ADVANCED_HREF = "/connections?muc=nang-cao"
export const pageSettingsHref = (id: number) => `/connections?muc=facebook&page=${id}`
