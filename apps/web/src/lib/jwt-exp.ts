/**
 * Decode trường `exp` (giây) của 1 JWT → mốc hết hạn tính bằng MILLISECONDS.
 * Chỉ đọc payload (KHÔNG verify chữ ký — verify là việc của BE). Dùng client-side
 * để biết khi nào nên gia hạn token chủ động.
 *
 * Trả `null` khi: token rỗng/null, không đủ 3 phần, payload không decode được,
 * hoặc không có `exp` dạng số.
 */
export function decodeJwtExpMs(token: string | null): number | null {
  const payload = decodePayload(token)
  return typeof payload?.exp === 'number' ? payload.exp * 1000 : null
}

/** Trường `iat` (giây, giờ MÁY CHỦ lúc cấp) → ms; dùng ước lệch đồng hồ máy so với máy chủ. Không có ⇒ `null`. */
export function decodeJwtIatMs(token: string | null): number | null {
  const payload = decodePayload(token)
  return typeof payload?.iat === 'number' ? payload.iat * 1000 : null
}

/**
 * `type` của access token: `null` = token công ty thường; `"no_org"` = phiên «chưa có công ty» (chỉ dùng được nhóm
 * `/auth/no-org/*`, mọi API công ty trả 401). Không decode được ⇒ `null`.
 */
export function decodeJwtType(token: string | null): string | null {
  const t = decodePayload(token)?.type
  return typeof t === 'string' ? t : null
}

/** Token «chưa có công ty»: gọi API công ty (bootstrap, telemetry…) chắc chắn 401 ⇒ đừng gọi. */
export function isNoOrgToken(token: string | null): boolean {
  return decodeJwtType(token) === 'no_org'
}

function decodePayload(token: string | null): { exp?: unknown; iat?: unknown; type?: unknown } | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    return JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown; type?: unknown }
  } catch {
    return null
  }
}
