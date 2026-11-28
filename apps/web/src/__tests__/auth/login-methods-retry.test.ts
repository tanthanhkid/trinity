import { describe, it, expect, vi, beforeEach } from 'vitest'

/** `/auth/methods` lỗi một lần không được làm web mất site key Turnstile cả phiên. */

const get = vi.fn()
vi.mock('@/lib/api-client', () => ({ default: { get: (...a: unknown[]) => get(...a) } }))

const METHODS = { email_login_enabled: true, google_enabled: false, password_login_enabled: true, signup_enabled: false, code_length: 6, resend_after: 30, expires_in: 600, turnstile_site_key: 'k' }

/** Mỗi lần gọi lần lượt lấy một kết quả: `Error`/đối tượng có `response` ⇒ bị từ chối, còn lại ⇒ `{ data }`. */
function replies(...rs: unknown[]) {
  let i = 0
  get.mockImplementation(() => {
    const r = rs[Math.min(i++, rs.length - 1)]
    return r instanceof Error || (typeof r === 'object' && r !== null && 'response' in r) ? Promise.reject(r) : Promise.resolve({ data: r })
  })
}

beforeEach(() => {
  get.mockClear()
})

describe('getLoginMethods', () => {
  it('lỗi mạng/5xx: thử lại rồi lấy được', async () => {
    const { getLoginMethods } = await import('@/lib/auth-api')
    replies(new Error('Network Error'), { response: { status: 502 } }, METHODS)
    expect(await getLoginMethods([0, 0])).toEqual(METHODS)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('404 (máy chủ cũ) ⇒ null ngay, không thử lại', async () => {
    const { getLoginMethods } = await import('@/lib/auth-api')
    replies({ response: { status: 404 } })
    expect(await getLoginMethods([0, 0])).toBeNull()
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('lỗi mạng cả 3 lần ⇒ null', async () => {
    const { getLoginMethods } = await import('@/lib/auth-api')
    replies(new Error('Network Error'))
    expect(await getLoginMethods([0, 0])).toBeNull()
    expect(get).toHaveBeenCalledTimes(3)
  })
})
