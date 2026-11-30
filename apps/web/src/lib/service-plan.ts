/** Gói dịch vụ của công ty đang dùng (`service_plan` trong `GET /org`) và nhận diện lỗi chạm trần của gói. */
import { isHttpError } from "./error-messages"

export interface ServicePlan {
  /** `false` = bản tự cài, `PLAN_LIMITS_ENABLED` tắt: không giới hạn, web ẩn thẻ gói. Máy chủ cũ không trả ⇒ coi là bật. */
  limits_enabled?: boolean
  /** Gói THỰC TẾ của công ty (docs/chinh-sach-goi.md): `custom` = hợp đồng riêng, hạn mức như Enterprise. */
  plan: "free" | "pro" | "enterprise" | "custom"
  label: string
  /** `owner` = theo gói của chủ sở hữu; `override` = quản trị nền tảng đặt riêng cho công ty. */
  source: "owner" | "override"
  owner_email: string | null
  /** Hạn gói của chủ (ISO). `null` = không hạn hoặc gói riêng của công ty. */
  expires_at: string | null
  /** Gói của chủ đã hết hạn nên đang tính như Free. */
  expired: boolean
  /** `null` = không giới hạn. */
  limits: { companies: number | null; contacts_per_company: number | null; users_per_company: number | null }
  /** `null` = máy chủ không đếm (giới hạn tắt hoặc gói không giới hạn). Khách đếm dừng ở trần + 1; người dùng gồm cả lời mời đang chờ. */
  usage: { contacts: number | null; users: number | null }
  /** Tính năng gắn gói mà gói hiện tại chưa có. */
  missing_features: { key: string; label: string }[]
}

/** Còn bao nhiêu ngày tới hạn (làm tròn lên); âm hoặc 0 = đã/đang hết hạn; `null` = không hạn. */
export function daysUntil(iso: string | null, now: Date = new Date()): number | null {
  if (!iso) return null
  const ms = new Date(iso).getTime() - now.getTime()
  if (Number.isNaN(ms)) return null
  return Math.ceil(ms / 86_400_000)
}

/** Ngưỡng báo sắp hết hạn của thẻ gói (ngày). */
export const EXPIRY_WARNING_DAYS = 7

export type PlanLimitKind = "companies" | "contacts"

/** Máy chủ trả 403 với `error: "plan_limit_companies" | "plan_limit_contacts"` khi chạm trần của gói. */
export function planLimitKind(err: unknown): PlanLimitKind | null {
  if (!isHttpError(err) || err.response?.status !== 403) return null
  const code = (err.response.data as { error?: unknown } | undefined)?.error
  if (code === "plan_limit_companies") return "companies"
  if (code === "plan_limit_contacts") return "contacts"
  return null
}

/** Phần trăm đã dùng (0 khi không giới hạn). */
export function usagePercent(used: number, limit: number | null): number {
  if (limit === null) return 0
  if (limit <= 0) return 100
  return Math.min(100, Math.round((used / limit) * 100))
}

/** "37 / 50" hoặc "37 / không giới hạn". */
export function usageText(used: number, limit: number | null): string {
  return `${used.toLocaleString("vi-VN")} / ${limit === null ? "không giới hạn" : limit.toLocaleString("vi-VN")}`
}
