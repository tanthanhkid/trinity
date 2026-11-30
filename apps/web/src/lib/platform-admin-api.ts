/**
 * Gọi API quản trị nền tảng (`/api/v1/platform-admin/*`). Khác mọi API còn lại: KHÔNG dùng token công ty, phiên admin nằm trong
 * cookie HttpOnly riêng (`trinity_pa`) nên chỉ cần `credentials: "same-origin"`; không đi qua `apiClient` (bộ chặn 401 của nó
 * sẽ thử làm mới phiên công ty rồi đẩy về /login).
 */

export type PlanId = "free" | "pro" | "enterprise"

export const PLAN_LABELS: Record<PlanId, string> = { free: "Free", pro: "Pro", enterprise: "Enterprise" }
export const PLAN_IDS: PlanId[] = ["free", "pro", "enterprise"]

export interface PlatformCompany {
  id: number
  name: string
  contacts: number | null
  /** Gói Enterprise: không đếm khách (contacts = null nghĩa là không giới hạn). */
  contacts_unlimited?: boolean
}

export interface PlatformUser {
  user_id: number
  email: string
  plan: PlanId
  enabled: boolean
  effective_plan: PlanId
  created_at: string
  company_count: number
  contacts_total: number
  companies: PlatformCompany[]
}

export interface PlatformUsersPage {
  data: PlatformUser[]
  total: number
  page: number
  per_page: number
}

export interface PlanChangeResult {
  email: string
  plan: PlanId
  enabled: boolean
  effective_plan: PlanId
  previous: { plan: PlanId; enabled: boolean }
}

export class PlatformAdminError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = "PlatformAdminError"
  }
}

const BASE = "/api/v1/platform-admin"

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new PlatformAdminError(0, "Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.")
  }
  const data = (await res.json().catch(() => null)) as { message?: unknown } | null
  if (!res.ok) {
    const m = data?.message
    const text = Array.isArray(m) ? m.join("; ") : typeof m === "string" ? m : "Có trục trặc, thử lại sau."
    throw new PlatformAdminError(res.status, text)
  }
  return data as T
}

export const platformAdminApi = {
  requestCode: (email: string) => call<{ message: string }>("POST", "/otp/request", { email }),
  verifyCode: (email: string, code: string) => call<{ email: string }>("POST", "/otp/verify", { email, code }),
  /** Cách đăng nhập đang bật. Máy chủ cũ (không có route) ⇒ chỉ mã email. */
  methods: async (): Promise<{ otp: boolean; password: boolean }> => {
    try {
      return await call<{ otp: boolean; password: boolean }>("GET", "/methods")
    } catch {
      return { otp: true, password: false }
    }
  },
  passwordLogin: (email: string, password: string) =>
    call<{ email: string }>("POST", "/password/login", { email, password }),
  logout: () => call<{ ok: boolean }>("POST", "/logout", {}),
  me: () => call<{ email: string }>("GET", "/me"),
  users: (p: { q?: string; page?: number; perPage?: number }) => {
    const qs = new URLSearchParams()
    if (p.q) qs.set("q", p.q)
    if (p.page) qs.set("page", String(p.page))
    if (p.perPage) qs.set("per_page", String(p.perPage))
    const s = qs.toString()
    return call<PlatformUsersPage>("GET", `/users${s ? `?${s}` : ""}`)
  },
  changePlan: (email: string, change: { plan?: PlanId; enabled?: boolean }) =>
    call<PlanChangeResult>("PATCH", "/users/plan", { email, ...change }),
}
