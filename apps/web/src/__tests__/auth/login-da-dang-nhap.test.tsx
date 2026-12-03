import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'

/** `/login` khi máy còn phiên: hỏi `/auth/me` rồi vào thẳng Tổng quan; phiên chết thì dọn token như cũ. */
const h = vi.hoisted(() => ({
  replace: vi.fn(),
  getMe: vi.fn(),
  setAuth: vi.fn(),
  clearTokens: vi.fn(),
  clearAuth: vi.fn(),
  state: { user: { id: 1 } as unknown, noOrg: false },
  tokens: { at: 'at' as string | null, rt: 'rt' as string | null },
}))

vi.mock('@/lib/auth-api', () => ({
  getMe: h.getMe,
  login: vi.fn(),
  isSignupEnabled: () => Promise.resolve(false),
  getLoginMethods: () =>
    Promise.resolve({ email_login_enabled: false, google_enabled: false, password_login_enabled: true, signup_enabled: false, code_length: 6, resend_after: 30, expires_in: 600 }),
  googleStartUrl: () => '/api/v1/auth/google/start',
  startEmailLogin: vi.fn(),
  verifyEmailCode: vi.fn(),
}))
vi.mock('@/lib/token-storage', () => ({
  getAccessToken: () => h.tokens.at,
  getRefreshToken: () => h.tokens.rt,
  setAccessToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearTokens: h.clearTokens,
}))
vi.mock('@/store/auth', () => {
  const useAuthStore = Object.assign(
    vi.fn((sel?: (s: unknown) => unknown) => {
      const s = { _hasHydrated: true, setAuth: h.setAuth, clearAuth: h.clearAuth }
      return sel ? sel(s) : s
    }),
    { getState: () => h.state, setState: vi.fn() },
  )
  return { useAuthStore }
})
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() }, Toaster: () => null }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ clear: vi.fn() }) }))
vi.mock('@/lib/api-client', () => ({ resetLogoutState: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: h.replace }) }))

async function renderLogin() {
  const LoginPage = (await import('@/app/login/page')).default
  return render(<LoginPage />)
}

describe('/login khi đã đăng nhập', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.state = { user: { id: 1 }, noOrg: false }
    h.tokens = { at: 'at', rt: 'rt' }
  })

  it('còn phiên ⇒ vào Tổng quan, không xoá token', async () => {
    h.getMe.mockResolvedValue({ user: { id: 1 } })
    await renderLogin()
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/dashboard'))
    expect(h.clearTokens).not.toHaveBeenCalled()
    expect(h.setAuth).toHaveBeenCalled()
  })

  it('mất mạng (không phản hồi) ⇒ giữ phiên, hiện form', async () => {
    h.getMe.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }))
    const { findByRole } = await renderLogin()
    expect(await findByRole('button', { name: /^đăng nhập$/i })).toBeTruthy()
    expect(h.clearTokens).not.toHaveBeenCalled()
    expect(h.replace).not.toHaveBeenCalled()
  })

  it('refresh token đã hết hạn ⇒ dọn ngay, không gọi máy chủ', async () => {
    const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '')
    h.tokens = { at: 'at', rt: `${b64({ alg: 'HS256' })}.${b64({ exp: Math.floor(Date.now() / 1000) - 60 })}.sig` }
    await renderLogin()
    await waitFor(() => expect(h.clearTokens).toHaveBeenCalled())
    expect(h.getMe).not.toHaveBeenCalled()
  })

  it('lỗi khác (vd lời gọi bị huỷ vì api-client đang đăng xuất) ⇒ dọn, không vào Tổng quan', async () => {
    h.getMe.mockRejectedValue(new Error('canceled'))
    await renderLogin()
    await waitFor(() => expect(h.clearTokens).toHaveBeenCalled())
    expect(h.replace).not.toHaveBeenCalled()
  })

  it('/auth/me báo phiên chưa có công ty ⇒ màn riêng', async () => {
    h.getMe.mockResolvedValue({ no_org: true })
    await renderLogin()
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/chua-co-cong-ty'))
  })

  it('đang kiểm phiên ⇒ form bị thay bằng vòng chờ', async () => {
    h.getMe.mockReturnValue(new Promise(() => {}))
    const { findByRole, queryByRole } = await renderLogin()
    expect(await findByRole('status', { name: /đang kiểm phiên/i })).toBeTruthy()
    expect(queryByRole('button', { name: /^đăng nhập$/i })).toBeNull()
  })

  it('phiên chết (/auth/me 401) ⇒ ở lại đăng nhập, dọn token', async () => {
    h.getMe.mockRejectedValue({ response: { status: 401 } })
    await renderLogin()
    await waitFor(() => expect(h.clearTokens).toHaveBeenCalled())
    expect(h.clearAuth).toHaveBeenCalled()
    expect(h.replace).not.toHaveBeenCalled()
  })

  it('token sót trong máy nhưng store không có người dùng ⇒ dọn, không hỏi máy chủ', async () => {
    h.state = { user: null, noOrg: false }
    await renderLogin()
    await waitFor(() => expect(h.clearTokens).toHaveBeenCalled())
    expect(h.getMe).not.toHaveBeenCalled()
    expect(h.replace).not.toHaveBeenCalled()
  })

  it('thiếu refresh token ⇒ dọn như cũ', async () => {
    h.tokens = { at: 'at', rt: null }
    await renderLogin()
    await waitFor(() => expect(h.clearTokens).toHaveBeenCalled())
    expect(h.getMe).not.toHaveBeenCalled()
  })

  it('phiên «chưa có công ty» ⇒ màn riêng', async () => {
    h.state = { user: null, noOrg: true }
    await renderLogin()
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/chua-co-cong-ty'))
    expect(h.getMe).not.toHaveBeenCalled()
  })
})
