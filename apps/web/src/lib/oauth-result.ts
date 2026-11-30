/** Kết quả quay về từ hộp thoại đăng nhập của mạng xã hội (`?social=connected|error|cancelled&network=&count=&reason=&notice=`). */
export type OAuthResult = { kind: "success" | "error" | "info"; text: string; detail?: string }

/** Tham số do máy chủ thêm vào địa chỉ quay về; gỡ hết khỏi URL sau khi đã báo. */
export const OAUTH_RESULT_PARAMS = ["social", "network", "count", "reason", "notice"] as const

const NETWORK_LABEL: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", threads: "Threads", youtube: "YouTube", linkedin: "LinkedIn" }

/** Chuyển tham số callback `social=` thành thông báo; `null` nếu URL không mang kết quả. */
export function oauthResultFromParams(p: URLSearchParams): OAuthResult | null {
  const r = p.get("social")
  if (!r) return null
  const net = NETWORK_LABEL[p.get("network") ?? ""] ?? "kênh"
  const notice = p.get("notice")?.slice(0, 700) || undefined
  if (r === "connected") {
    const n = Number(p.get("count") ?? 0)
    const text = p.get("network") === "facebook" ? `Đã nối ${n} Page Facebook.` : `Đã liên kết ${n} kênh ${net}.`.replace("kênh kênh", "kênh")
    return { kind: "success", text, detail: notice }
  }
  if (r === "cancelled") return { kind: "info", text: `Đã huỷ liên kết ${net}.` }
  return {
    kind: "error",
    text: p.get("reason")?.slice(0, 700) || `Liên kết ${net} không thành công. Bạn thử lại, hoặc kiểm cấu hình ứng dụng của mạng.`,
  }
}

/** Đường dẫn hiện tại bỏ các tham số kết quả (và không mang `#_=_` của Facebook). */
export function stripOAuthParams(pathname: string, p: URLSearchParams): string {
  const q = new URLSearchParams(p.toString())
  for (const k of OAUTH_RESULT_PARAMS) q.delete(k)
  const s = q.toString()
  return s ? `${pathname}?${s}` : pathname
}

export const OAUTH_EVENT = "trinity:oauth-result"

let pending: OAuthResult | null = null

/** Báo kết quả cho thanh thông báo; nếu thanh chưa gắn thì giữ lại cho tới khi nó gắn. */
export function pushOAuthResult(detail: OAuthResult) {
  pending = detail
  window.dispatchEvent(new CustomEvent<OAuthResult>(OAUTH_EVENT, { detail }))
}

export function takePendingOAuthResult(): OAuthResult | null {
  const r = pending
  pending = null
  return r
}
