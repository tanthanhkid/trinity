import { beforeEach, describe, expect, it, vi } from "vitest"

// Sentry TRINITY-WEB-H: 401 khi máy không còn refresh token là phiên hết bình thường — đăng xuất, KHÔNG báo lỗi lên Sentry/log.
type ResInterceptor = (e: unknown) => Promise<unknown>
const { resUse, logError } = vi.hoisted(() => ({ resUse: vi.fn(), logError: vi.fn() }))
vi.mock("axios", () => {
  const isAxiosError = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { isAxiosError?: boolean }).isAxiosError === true
  const instance = { interceptors: { request: { use: vi.fn() }, response: { use: (...a: unknown[]) => resUse(...a) } }, post: vi.fn(), get: vi.fn() }
  return { default: { create: () => instance, post: vi.fn(), isAxiosError }, isAxiosError }
})
vi.mock("@/lib/fe-logger", () => ({ logFrontendError: (...a: unknown[]) => logError(...a), logFrontendEvent: vi.fn() }))

const store = vi.hoisted(() => ({ access: null as string | null, refresh: null as string | null }))
vi.mock("@/lib/token-storage", () => ({
  getAccessToken: () => store.access,
  getRefreshToken: () => store.refresh,
  setAccessToken: (t: string) => { store.access = t },
  setRefreshToken: (t: string) => { store.refresh = t },
  clearTokens: () => { store.access = null; store.refresh = null },
}))

let onError: ResInterceptor
beforeEach(async () => {
  vi.resetModules()
  resUse.mockClear()
  logError.mockClear()
  await import("@/lib/api-client")
  onError = resUse.mock.calls[0][1] as ResInterceptor
  store.access = "a"
  store.refresh = null
})

function err401(url: string) {
  const headers = { set: vi.fn() }
  return { isAxiosError: true, response: { status: 401 }, config: { url, headers } }
}

describe("response interceptor — 401 khi không còn refresh token", () => {
  it("đăng xuất (xoá token), từ chối request, không ghi log lỗi", async () => {
    await expect(onError(err401("/contacts"))).rejects.toThrow("No refresh token")
    expect(store.access).toBeNull()
    expect(logError).not.toHaveBeenCalled()
  })
})
