import apiClient from './api-client'
import { clearTokens, setAccessToken, setRefreshToken, getAccessToken, getRefreshToken } from './token-storage'
import type { AuthMe, AuthTokens } from '../types/auth'
import { TURNSTILE_HEADER } from './turnstile'

/** Token Cloudflare Turnstile (nếu có) đi trong header, không trộn vào body. */
function turnstileHeaders(token?: string) {
  return token ? { headers: { [TURNSTILE_HEADER]: token } } : undefined
}

// BE trả `{ company, org, orgs, user, role, isAdmin, isOwner }` cho CẢ `/auth/me` LẪN login/refresh; quyền giao diện
// suy từ `role` trong `useAuthStore.setAuth`.
export interface LoginResponseRaw extends AuthMe {
  access_token: string
  refresh_token: string
  /** `true` ⇒ phiên «chưa có công ty» (xem `AuthMe.noOrg`). */
  no_org?: boolean
  locked_org?: string | null
}

export interface LoginResult extends AuthMe {
  tokens: AuthTokens
}

export function toLoginResult(data: LoginResponseRaw): LoginResult {
  return {
    user: data.user,
    role: data.role,
    org: data.org,
    orgs: data.orgs,
    roles: data.roles,
    permissions: data.permissions,
    isAdmin: data.isAdmin,
    isOwner: data.isOwner,
    company: data.company,
    noOrg: data.no_org === true,
    lockedOrg: data.locked_org ?? null,
    tokens: { accessToken: data.access_token, refreshToken: data.refresh_token },
  }
}

// ── Màn «Chưa có công ty» (`/auth/no-org/*`, token riêng) ──────────────────────

export interface NoOrgInvitation {
  id: number
  org_id: number
  org_name: string
  role_name: string
  invited_by_name: string | null
  expires_at: string
}

export interface NoOrgOverview {
  user: { id: number; email: string; full_name: string; avatar_url: string | null }
  plan: { plan: string; label: string; company_limit: number | null; owned_companies: number }
  can_create: boolean
  /** Số công ty còn được tạo theo gói (đã tính trần 20). */
  companies_left: number
  /** Tên công ty đang khoá tài khoản (nếu có). */
  locked_org: string | null
  invitations: NoOrgInvitation[]
}

export async function getNoOrgOverview(): Promise<NoOrgOverview> {
  return (await apiClient.get<NoOrgOverview>('/auth/no-org/me')).data
}

/** Tạo công ty đầu tiên từ màn «Chưa có công ty» ⇒ phiên công ty bình thường. */
export async function createFirstOrg(name: string): Promise<LoginResult> {
  return toLoginResult((await apiClient.post<LoginResponseRaw>('/auth/no-org/orgs', { name })).data)
}

/** Nhận một lời mời đang chờ (theo id) ⇒ phiên công ty bình thường. */
export async function acceptPendingInvitation(id: number): Promise<LoginResult> {
  return toLoginResult((await apiClient.post<LoginResponseRaw>(`/auth/no-org/invitations/${id}/accept`)).data)
}

export async function logoutNoOrg(clearAuth: () => void): Promise<void> {
  try {
    await apiClient.post('/auth/no-org/logout')
  } catch {
    // Máy chủ không tới được: phiên này không có trạng thái phía máy chủ, bỏ token là đủ.
  }
  clearTokens()
  clearAuth()
}

export async function login(email: string, password: string, turnstileToken?: string): Promise<LoginResult> {
  const { data } = await apiClient.post<LoginResponseRaw>('/auth/login', { email, password }, turnstileHeaders(turnstileToken))
  return toLoginResult(data)
}

// ── Đăng nhập không mật khẩu (#675) ─────────────────────────────────────────

/** `GET /auth/methods`: cách đăng nhập bản cài đặt này bật (thiếu SMTP ⇒ không có email, thiếu Google ⇒ không có nút). */
export interface LoginMethods {
  email_login_enabled: boolean
  google_enabled: boolean
  password_login_enabled: boolean
  signup_enabled: boolean
  code_length: number
  resend_after: number
  expires_in: number
  /** Có ⇒ máy chủ bắt buộc token Cloudflare Turnstile ở gửi mã / gửi lại mã / mã lời mời / đăng nhập mật khẩu. */
  turnstile_site_key?: string | null
}

/**
 * Máy chủ chưa có route (bản cũ, 404) ⇒ `null` ngay. Lỗi mạng/5xx ⇒ thử lại tối đa 3 lần (lùi 0,5 s rồi 1,5 s) — để một lần
 * rớt mạng không làm web mất site key Turnstile cả phiên; vẫn hỏng ⇒ `null`: màn đăng nhập về form mật khẩu như cũ.
 */
export async function getLoginMethods(backoffMs: readonly number[] = [500, 1500]): Promise<LoginMethods | null> {
  for (let i = 0; ; i++) {
    try {
      const { data } = await apiClient.get<LoginMethods>('/auth/methods')
      return data && typeof data.email_login_enabled === 'boolean' ? data : null
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if ((status !== undefined && status < 500) || i >= backoffMs.length) return null
      await new Promise((r) => setTimeout(r, backoffMs[i]))
    }
  }
}

export interface EmailStartResult {
  message: string
  /** Email đã che: `a***@gmail.com`. */
  email: string
  expires_in: number
  resend_after: number
}

/** Gửi mã 6 số + link tới email. Luôn trả như nhau dù email có tài khoản hay không. */
export async function startEmailLogin(email: string, turnstileToken?: string): Promise<EmailStartResult> {
  const { data } = await apiClient.post<EmailStartResult>('/auth/email/start', { email }, turnstileHeaders(turnstileToken))
  return data
}

export async function verifyEmailCode(email: string, code: string): Promise<LoginResult> {
  const { data } = await apiClient.post<LoginResponseRaw>('/auth/email/verify', { email, code })
  return toLoginResult(data)
}

/** Link trong thư: `/auth/email#token=…`. */
export async function redeemEmailLink(token: string): Promise<LoginResult> {
  const { data } = await apiClient.post<LoginResponseRaw>('/auth/email/callback', { token })
  return toLoginResult(data)
}

/** Vé một lần sau Google: `/auth/complete#ticket=…`. */
export async function redeemLoginTicket(ticket: string): Promise<LoginResult> {
  const { data } = await apiClient.post<LoginResponseRaw>('/auth/ticket', { ticket })
  return toLoginResult(data)
}

/** Địa chỉ bắt đầu đăng nhập Google (điều hướng cả trang, máy chủ chuyển sang Google). */
export function googleStartUrl(next?: string | null): string {
  const q = next ? `?next=${encodeURIComponent(next)}` : ''
  return `/api/v1/auth/google/start${q}`
}

/** Gửi mã xác nhận tới email của lời mời. */
export async function sendInvitationCode(
  token: string,
  turnstileToken?: string,
): Promise<{ email: string; expires_in: number; resend_after: number }> {
  const { data } = await apiClient.post<{ email: string; expires_in: number; resend_after: number }>(
    '/auth/invitations/send-code',
    { token },
    turnstileHeaders(turnstileToken),
  )
  return data
}

/** Cài đặt › Tài khoản. */
export interface AccountOverview {
  has_password: boolean
  identities: { provider: string; email: string | null; created_at: string; last_login_at: string | null }[]
  email_login_enabled: boolean
  google_enabled: boolean
  password_login_enabled: boolean
}

export async function getAccount(): Promise<AccountOverview> {
  const { data } = await apiClient.get<AccountOverview>('/auth/account')
  return data
}

/** Bắt đầu liên kết Google cho tài khoản đang đăng nhập: trả URL Google (máy chủ đặt cookie state). */
export async function startGoogleLink(next: string): Promise<string> {
  const { data } = await apiClient.post<{ url: string }>('/auth/google/link', { next })
  return data.url
}

export async function unlinkGoogle(): Promise<{ message: string }> {
  const { data } = await apiClient.delete<{ message: string }>('/auth/account/identities/google')
  return data
}

export async function setAccountPassword(input: { new_password: string; current_password?: string }): Promise<{ message: string }> {
  const { data } = await apiClient.put<{ message: string }>('/auth/account/password', input)
  return data
}

export async function removeAccountPassword(current_password: string): Promise<{ message: string }> {
  const { data } = await apiClient.delete<{ message: string }>('/auth/account/password', { data: { current_password } })
  return data
}

export interface RegisterInput {
  company_name: string
  full_name: string
  email: string
  password: string
}

/** Sign-up (multi-tenant installs): creates a new company owned by this account and returns a logged-in session. */
export async function registerCompany(input: RegisterInput): Promise<LoginResult> {
  const { data } = await apiClient.post<LoginResponseRaw>('/auth/register', input)
  return toLoginResult(data)
}

export async function isSignupEnabled(): Promise<boolean> {
  try {
    const { data } = await apiClient.get<{ enabled: boolean }>('/auth/signup-enabled')
    return data.enabled === true
  } catch {
    return false
  }
}

export async function getMe(): Promise<AuthMe> {
  const { data } = await apiClient.get<AuthMe>('/auth/me')
  return data
}

export async function refreshToken(token: string): Promise<AuthTokens> {
  const { data } = await apiClient.post<LoginResponseRaw>('/auth/refresh', {
    refresh_token: token,
  })
  const tokens = { accessToken: data.access_token, refreshToken: data.refresh_token }
  setAccessToken(tokens.accessToken)
  setRefreshToken(tokens.refreshToken)
  return tokens
}

export async function logout(clearAuth: () => void): Promise<void> {
  // Await server thu hồi phiên (gửi kèm refresh token) trước khi clearTokens để Authorization header còn hợp lệ
  const token = getAccessToken()
  if (token) {
    try {
      await apiClient.post('/auth/logout', { refresh_token: getRefreshToken() ?? undefined })
    } catch {
      // Server unreachable — tokens sẽ tự hết hạn (15m access, 7d refresh)
    }
  }
  clearTokens()
  clearAuth()
}
