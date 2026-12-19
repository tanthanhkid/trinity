import axios, {
  type AxiosInstance,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import { errorMessage, errorSentence } from "@/lib/error-messages"
import type { Grants, OrgRole } from '@trinity/rbac'
import {
  getAccessToken,
  getRefreshToken,
  setAccessToken,
  setRefreshToken,
  clearTokens,
} from './token-storage'
import { logFrontendError } from './fe-logger'
import { decodeJwtExpMs, decodeJwtIatMs } from './jwt-exp'
import { isNoOrgAllowedPath } from './landing'
import type { AuthMe, Company, OrgSummary, Role, User } from '../types/auth'

// Trình duyệt: /api/v1 (tương đối, cùng origin, không CORS) — qua route handler của Next (compose cũ) hoặc qua Rust (cấu hình lai).
// Phía server (SSR) Node fetch không dùng được URL tương đối: dùng INTERNAL_API_URL, rồi NEXT_PUBLIC_API_URL nếu là URL tuyệt đối,
// cuối cùng http://127.0.0.1:4000/api/v1.
const SERVER_FALLBACK_URL = 'http://127.0.0.1:4000/api/v1'
function resolveServerBaseUrl(): string {
  const internal = process.env.INTERNAL_API_URL
  if (internal) return internal
  const pub = process.env.NEXT_PUBLIC_API_URL
  if (pub && /^https?:\/\//i.test(pub)) return pub
  return SERVER_FALLBACK_URL
}
const BASE_URL = typeof window !== 'undefined' ? '/api/v1' : resolveServerBaseUrl()

const AUTH_SKIP_URLS = ['/auth/login', '/auth/refresh']
// Đăng nhập không mật khẩu (#675): 401 ở đây (tài khoản khoá, sai Wi-Fi văn phòng) là câu trả lời cho người đang đăng nhập,
// KHÔNG phải token hết hạn ⇒ không làm mới token / không đăng xuất cưỡng bức.
const NO_REFRESH_URLS = ['/auth/email/', '/auth/ticket', '/auth/invitations/accept', '/auth/logout']

// 🔴 RBAC quyền + phạm vi — `/auth/refresh` nay trả THÊM
// `user`/`roles`/`permissions`/`isAdmin` (spec §5.2, cùng shape login/`/auth/me`)
// để FE có quyền mới ngay mà không cần gọi thêm request. 4 field đó khai
// OPTIONAL — cửa sổ deploy web-trước-auth có thể còn gặp response CŨ (chỉ
// token), khi đó giữ nguyên `permissions`/`roles`/`isAdmin` đang có trong
// store (KHÔNG ép về rỗng).
interface RefreshResponse {
  accessToken: string
  refreshToken: string
  user?: User
  roles?: Role[]
  permissions?: Grants
  isAdmin?: boolean
  isOwner?: boolean
  role?: OrgRole
  org?: OrgSummary
  orgs?: OrgSummary[]
  company?: Company
  /** Tổ chức của phiên đã bị xoá: máy chủ cho vào tổ chức khác của người dùng. */
  org_switched?: boolean
  /** Không còn công ty nào: phiên «chưa có công ty» (token riêng). */
  no_org?: boolean
  locked_org?: string | null
}

type FailedQueueItem = {
  resolve: (token: string) => void
  reject: (error: unknown) => void
}

let isRefreshing = false
let isLoggingOut = false
let failedQueue: FailedQueueItem[] = []

/**
 * `/auth/refresh` báo `org_switched`: tổ chức của phiên đã bị xoá, máy chủ cho vào tổ chức khác của người dùng. Bỏ cache của
 * tổ chức cũ và nạp lại Tổng quan thay vì để người dùng nhìn dữ liệu cũ hay phải đăng nhập lại.
 */
function landInOtherOrgIfSwitched(data: unknown): void {
  if (!data) return
  // Rời / bị xoá khỏi công ty cuối (hoặc công ty cuối bị xoá): máy chủ cấp phiên «chưa có công ty» thay vì đăng xuất.
  // Đang ở màn đó rồi (làm mới token định kỳ) thì không điều hướng lại.
  if ((data as { no_org?: unknown }).no_org === true) {
    if (typeof window === 'undefined' || isNoOrgAllowedPath(window.location.pathname)) return
    isLoggingOut = true
    void import('./query-client').then(({ queryClient }) => {
      void queryClient.cancelQueries()
      queryClient.clear()
      window.location.assign('/chua-co-cong-ty')
    })
    return
  }
  if ((data as { org_switched?: unknown }).org_switched !== true) return
  isLoggingOut = true
  void import('./query-client').then(({ queryClient }) => {
    void queryClient.cancelQueries()
    queryClient.clear()
    if (typeof window !== 'undefined') window.location.assign('/dashboard')
  })
}

/**
 * Đổi tổ chức / vào tổ chức mới rồi nạp lại trang: từ lúc gọi, mọi request của trang CŨ bị chặn (không gửi token lẫn
 * tổ chức cũ-mới, không sinh 401 thoáng qua trên /bootstrap, /integrations/ai-connections…). Trang nạp lại bắt đầu sạch.
 */
export function freezeApiForNavigation(): void {
  isLoggingOut = true
}

function forceLogout(): void {
  if (isLoggingOut) return
  isLoggingOut = true
  const doRedirect = (): void => {
    clearTokens()
    if (typeof window !== 'undefined') {
      window.location.replace('/login')
    }
  }
  doRedirect()
}

const REFRESH_MAX_ATTEMPTS = 3
const REFRESH_RETRY_BASE_MS = 400

/**
 * Gia hạn token, RETRY khi lỗi tạm thời (mất mạng / 5xx / timeout). Chỉ ném lỗi
 * (→ forceLogout) khi refresh token thực sự không hợp lệ (401/403) hoặc đã hết
 * lượt thử. Tránh đá user ra login chỉ vì 1 lần trục trặc mạng giữa chừng.
 */
async function refreshTokens(refreshToken: string): Promise<RefreshResponse> {
  let lastError: unknown
  for (let attempt = 0; attempt < REFRESH_MAX_ATTEMPTS; attempt++) {
    try {
      const { data } = await axios.post<RefreshResponse>(
        `${BASE_URL}/auth/refresh`,
        { refresh_token: refreshToken },
      )
      return data
    } catch (err) {
      lastError = err
      const status = axios.isAxiosError(err) ? err.response?.status : undefined
      if (status === 401 || status === 403) throw err
      if (attempt < REFRESH_MAX_ATTEMPTS - 1) {
        await new Promise((r) => setTimeout(r, REFRESH_RETRY_BASE_MS * (attempt + 1)))
      }
    }
  }
  throw lastError
}

/** Reset the logout guard so a fresh login can make API calls again. */
function resetLogoutState(): void {
  isLoggingOut = false
}

/**
 * Dựng lại `AuthMe` từ response `/auth/refresh` — ưu tiên `user`/`roles`/
 * `permissions`/`isAdmin` MỚI (BE nay trả kèm, spec §5.2); response CŨ (cửa sổ
 * deploy lệch version, chỉ có token) → giữ NGUYÊN state hiện có trong store
 * thay vì ép về rỗng. `null` khi store CŨNG chưa có user (chưa từng đăng nhập
 * trong phiên này) — khi đó không gọi `setAuth`, chỉ cập nhật token.
 */
function resolveRefreshedAuthMe(
  data: RefreshResponse,
  current: {
    user: User | null
    roles: Role[]
    permissions: Grants
    isAdmin: boolean
    isOwner: boolean
    role: OrgRole | null
    org: OrgSummary | null
    orgs: OrgSummary[]
  },
): AuthMe | null {
  const user = data.user ?? current.user
  if (!user) return null
  if (data.no_org === true) return { user, noOrg: true, lockedOrg: data.locked_org ?? null }
  return {
    user,
    role: data.role ?? current.role ?? undefined,
    org: data.org ?? current.org ?? undefined,
    orgs: data.orgs ?? current.orgs,
    roles: data.roles ?? current.roles,
    permissions: data.permissions ?? current.permissions,
    isAdmin: data.isAdmin ?? current.isAdmin,
    isOwner: data.isOwner ?? current.isOwner,
    company: data.company,
  }
}

function processQueue(error: unknown, token: string | null): void {
  failedQueue.forEach((item) => {
    if (error) {
      item.reject(error)
    } else if (token) {
      item.resolve(token)
    }
  })
  failedQueue = []
}

/**
 * Gia hạn access token CHỦ ĐỘNG (proactive) rồi lưu vào storage + Zustand.
 *
 * Dùng CHUNG guard `isRefreshing`/`failedQueue` với response interceptor → khi
 * scheduler (proactive) và interceptor (reactive 401) cùng muốn refresh, chỉ 1
 * lần gọi `/auth/refresh` thực sự chạy; bên còn lại chờ qua hàng đợi (tránh race
 * xoay refresh token → đăng xuất oan).
 *
 * KHÔNG tự `forceLogout`: scheduler NUỐT lỗi; request interceptor (làm mới trước khi gửi) chỉ đăng xuất khi máy chủ
 * từ chối refresh token (401/403), còn lại để interceptor reactive quyết định.
 *
 * Mục đích: request KHÔNG đi qua axios interceptor (vd `fetch()` thô)
 * luôn đọc được token còn hiệu lực → diệt lỗi 401 "Token hết hạn" rải rác.
 */
/**
 * Không còn refresh token (đã đăng xuất ở tab khác, xoá storage, phiên hết): kết cục bình thường của phiên, nhánh gọi tự
 * đăng xuất/giữ phiên như đã định — không phải lỗi của trang, nên không ghi log lỗi / Sentry (Sentry TRINITY-WEB-H).
 */
const NO_REFRESH_TOKEN = 'No refresh token'
function isNoRefreshToken(err: unknown): boolean {
  return err instanceof Error && err.message === NO_REFRESH_TOKEN
}

async function performTokenRefresh(): Promise<string> {
  if (isLoggingOut) throw new Error('Đang đăng xuất')
  if (isRefreshing) {
    // Một refresh đang chạy → chờ kết quả qua hàng đợi chung (KHÔNG gọi lại).
    return new Promise<string>((resolve, reject) => {
      failedQueue.push({ resolve, reject })
    })
  }
  isRefreshing = true
  try {
    const currentRefreshToken = getRefreshToken()
    if (!currentRefreshToken) throw new Error(NO_REFRESH_TOKEN)
    const data = await refreshTokens(currentRefreshToken)
    // Đăng xuất / đổi tổ chức trong lúc chờ: không ghi token mới (ghi lại là hồi sinh phiên vừa đăng xuất).
    if (isLoggingOut) throw new Error('Đang đăng xuất')
    const newAccessToken =
      data.accessToken ?? (data as unknown as Record<string, string>).access_token
    const newRefreshToken =
      data.refreshToken ?? (data as unknown as Record<string, string>).refresh_token
    if (!newAccessToken) throw new Error('Invalid refresh response')
    learnServerClock(newAccessToken)
    setAccessToken(newAccessToken)
    if (newRefreshToken) setRefreshToken(newRefreshToken)
    const { useAuthStore } = await import('../store/auth')
    const current = useAuthStore.getState()
    const tokens = {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken ?? currentRefreshToken,
    }
    const authMe = resolveRefreshedAuthMe(data, current)
    if (authMe) {
      useAuthStore.getState().setAuth(authMe, tokens)
    } else {
      useAuthStore.setState(tokens)
    }
    processQueue(null, newAccessToken)
    landInOtherOrgIfSwitched(data)
    return newAccessToken
  } catch (err) {
    processQueue(err, null)
    throw err
  } finally {
    isRefreshing = false
  }
}

const apiClient: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  headers: { 'Content-Type': 'application/json' },
})

/**
 * Access token đã (hoặc sắp, trong 5 giây) hết hạn lúc gửi ⇒ làm mới TRƯỚC rồi mới gửi. Mở lại tab sau hơn 15 phút, mọi lời
 * gọi đầu trang (bootstrap, /auth/me…) từng đi bằng token cũ ⇒ 401 rồi mới làm mới: chạy đúng nhưng console đỏ và chậm một
 * vòng. Làm mới bị máy chủ từ chối (401/403: refresh token hết hạn/thu hồi) ⇒ đăng xuất như nhánh 401; lỗi tạm (mạng, 5xx)
 * ⇒ gửi bằng token cũ, nhánh 401 bên dưới quyết định như trước.
 */
const EXPIRY_SKEW_MS = 5_000
/**
 * Trong nhóm /auth/* chỉ các route CẦN phiên công ty mới làm mới trước. Route công khai (methods, register, signup-enabled,
 * lời mời, email…), đăng xuất và nhóm no-org thì không: token cũ nằm lại trong máy không được làm chúng đá sang /login.
 */
const AUTH_SESSION_ROUTE = /^\/auth\/(me|account|profile|password|google\/link)(\/|\?|$)/
function needsProactiveRefresh(url: string): boolean {
  const path = url.startsWith(BASE_URL) ? url.slice(BASE_URL.length) : url
  return !path.startsWith('/auth/') || AUTH_SESSION_ROUTE.test(path)
}
/**
 * Giờ máy chủ − giờ máy (ms), học từ `iat` của token vừa cấp. Đồng hồ máy lệch (nhanh hay chậm bao nhiêu cũng vậy) thì so
 * hạn token theo giờ máy chủ ước được — không thì đồng hồ nhanh làm mọi request đều đi làm mới.
 */
let serverClockOffsetMs = 0
function learnServerClock(token: string): void {
  const iat = decodeJwtIatMs(token)
  if (iat != null) serverClockOffsetMs = iat - Date.now()
}
async function freshAccessToken(url: string): Promise<string | null> {
  const token = getAccessToken()
  if (!token || !getRefreshToken() || !needsProactiveRefresh(url)) return token
  const exp = decodeJwtExpMs(token)
  if (exp == null || exp - (Date.now() + serverClockOffsetMs) > EXPIRY_SKEW_MS) return token
  return performTokenRefresh()
}

function abortedConfig(config: InternalAxiosRequestConfig): InternalAxiosRequestConfig {
  const controller = new AbortController()
  controller.abort()
  config.signal = controller.signal
  return config
}

apiClient.interceptors.request.use(
  async (config: InternalAxiosRequestConfig): Promise<InternalAxiosRequestConfig> => {
    // Block all requests once logout is triggered
    if (isLoggingOut) return abortedConfig(config)
    // Mặc định JSON khiến axios biến FormData thành JSON (máy chủ báo "Thiếu tệp"): tệp luôn đi multipart, trình duyệt tự gắn boundary.
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) config.headers.set('Content-Type', 'multipart/form-data')
    const url = config.url ?? ''
    const isAuthSkip = AUTH_SKIP_URLS.some((skip) => url.includes(skip))
    if (!isAuthSkip) {
      let token: string | null
      try {
        token = await freshAccessToken(url)
      } catch (refreshError) {
        if (isLoggingOut) return abortedConfig(config)
        if (!isNoRefreshToken(refreshError)) logFrontendError(refreshError, { component: 'api-client', context: 'token-refresh-proactive', originalUrl: url })
        const status = axios.isAxiosError(refreshError) ? refreshError.response?.status : undefined
        // Máy chủ từ chối refresh token ⇒ phiên hết thật: đăng xuất như nhánh 401, không gửi request này.
        if (status === 401 || status === 403) {
          forceLogout()
          return abortedConfig(config)
        }
        // Lỗi tạm (mạng vừa nối lại, máy chủ đang khởi động lại): giữ phiên, gửi bằng token cũ như trước khi có đường này.
        token = getAccessToken()
      }
      // Trong lúc chờ làm mới mà phiên bị đăng xuất / đổi tổ chức ⇒ không gửi (tránh ghi dữ liệu vào nhầm tổ chức).
      if (isLoggingOut) return abortedConfig(config)
      if (token) {
        config.headers.set('Authorization', `Bearer ${token}`)
      }
    }
    return config
  },
  (error: unknown) => Promise.reject(error),
)

apiClient.interceptors.response.use(
  (response: AxiosResponse) => response,
  async (error: unknown) => {
    if (isLoggingOut) return Promise.reject(error)
    if (!axios.isAxiosError(error)) return Promise.reject(error)

    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean }

    if (error.response?.status !== 401 || originalRequest._retry) {
      return Promise.reject(error)
    }

    const url = originalRequest.url ?? ''
    if (url.includes('/auth/refresh')) {
      forceLogout()
      return Promise.reject(error)
    }
    if (url.endsWith('/auth/login') || NO_REFRESH_URLS.some((u) => url.includes(u))) {
      return Promise.reject(error)
    }

    if (isRefreshing) {
      return new Promise<AxiosResponse>((resolve, reject) => {
        failedQueue.push({
          resolve: (token: string) => {
            originalRequest.headers.set('Authorization', `Bearer ${token}`)
            resolve(apiClient(originalRequest))
          },
          reject,
        })
      })
    }

    originalRequest._retry = true
    isRefreshing = true

    try {
      const currentRefreshToken = getRefreshToken()
      if (!currentRefreshToken) {
        throw new Error(NO_REFRESH_TOKEN)
      }
      const data = await refreshTokens(currentRefreshToken)
      if (isLoggingOut) {
        processQueue(error, null)
        return Promise.reject(error)
      }
      const newAccessToken = data.accessToken ?? (data as unknown as Record<string, string>).access_token
      const newRefreshToken = data.refreshToken ?? (data as unknown as Record<string, string>).refresh_token
      if (!newAccessToken) {
        throw new Error('Invalid refresh response')
      }
      learnServerClock(newAccessToken)
      setAccessToken(newAccessToken)
      if (newRefreshToken) setRefreshToken(newRefreshToken)
      // Sync refreshed tokens to Zustand store so UI stays in sync
      const { useAuthStore } = await import('../store/auth')
      const current = useAuthStore.getState()
      const authMe = resolveRefreshedAuthMe(data, current)
      if (authMe) {
        useAuthStore.getState().setAuth(authMe, {
          accessToken: newAccessToken,
          refreshToken: newRefreshToken ?? currentRefreshToken,
        })
      } else {
        useAuthStore.setState({ accessToken: newAccessToken, refreshToken: newRefreshToken ?? currentRefreshToken })
      }
      processQueue(null, newAccessToken)
      landInOtherOrgIfSwitched(data)
      originalRequest.headers.set('Authorization', `Bearer ${newAccessToken}`)
      return apiClient(originalRequest)
    } catch (refreshError) {
      if (!isNoRefreshToken(refreshError)) {
        logFrontendError(refreshError, {
          component: 'api-client',
          context: 'token-refresh',
          originalUrl: originalRequest.url,
        })
      }
      processQueue(refreshError, null)
      forceLogout()
      return Promise.reject(refreshError)
    } finally {
      isRefreshing = false
    }
  },
)

/**
 * Gửi một lệnh lúc trang đang đóng (`pagehide`): XHR của axios có thể bị trình duyệt huỷ giữa chừng,
 * `fetch` với `keepalive` thì được phép chạy tiếp sau khi tab đóng. Không chờ kết quả.
 */
export function sendKeepalive(method: "DELETE" | "POST" | "PATCH", path: string): void {
  try {
    const token = getAccessToken()
    void fetch(`${BASE_URL}${path}`, {
      method,
      keepalive: true,
      credentials: "include",
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).catch(() => {})
  } catch {
    /* môi trường không có fetch: bỏ qua, lệnh sẽ không gửi */
  }
}

/** Yêu cầu không tới được máy chủ (mất mạng, máy chủ không phản hồi). */
export const NETWORK_ERROR_MESSAGE = errorSentence("network")
/** Máy chủ phản hồi quá lâu. */
export const TIMEOUT_MESSAGE = errorSentence("timeout")

/**
 * Câu lỗi tiếng Việt cho người dùng — qua bảng thông điệp chung `lib/error-messages.ts`.
 * `fallback` = việc không làm được ("Không lưu được"); phần "chuyện gì + cách sửa" lấy theo loại lỗi.
 * Máy chủ có câu giải thích tiếng Việt ⇒ dùng câu đó; chữ tiếng Anh / mã lỗi của máy chủ KHÔNG hiện ra.
 */
export function getApiErrorMessage(err: unknown, fallback: string): string {
  return errorMessage(err, fallback)
}

export { forceLogout, resetLogoutState, refreshTokens, performTokenRefresh }
export default apiClient
