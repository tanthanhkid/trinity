/** Màn của tài khoản đăng nhập đúng nhưng không còn công ty hoạt động nào. */
export const NO_ORG_PATH = "/chua-co-cong-ty"

/** Trang đích sau đăng nhập: phiên «chưa có công ty» vào màn riêng, còn lại theo `next` (hoặc Tổng quan). */
export function landingPath(res: { noOrg?: boolean }, next?: string | null): string {
  return res.noOrg ? NO_ORG_PATH : (next ?? "/dashboard")
}

/** Đường dẫn công khai/đăng nhập mà phiên «chưa có công ty» được ở lại (mọi đường khác bị đưa về màn riêng). */
const NO_ORG_ALLOWED_PREFIXES = [NO_ORG_PATH, "/login", "/register", "/invite", "/auth", "/privacy", "/terms", "/s/"]

export function isNoOrgAllowedPath(pathname: string | null | undefined): boolean {
  if (!pathname) return true
  return NO_ORG_ALLOWED_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : `${p}/`))
}
