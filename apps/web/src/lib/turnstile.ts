'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Cloudflare Turnstile cho các bước đăng nhập công khai (gửi mã email, gửi lại mã, mã lời mời, đăng nhập mật khẩu).
 *
 * - Máy chủ trả `turnstile_site_key` trong `GET /auth/methods` khi bắt buộc token; không có ⇒ không nạp gì.
 * - Script `api.js?render=explicit` chỉ nạp khi có site key, một lần cho cả trang (lỗi tải thì cho thử lại).
 * - Widget chế độ `interaction-only`: thường không hiện gì; Cloudflare cần người dùng bấm thì ô kiểm hiện trong khung.
 * - Lấy token NGAY trước khi gọi API, token dùng một lần ⇒ gọi xong (thành công hay lỗi) thì gỡ widget, lần sau dựng mới.
 */

export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
/** Header máy chủ đọc token. */
export const TURNSTILE_HEADER = 'CF-Turnstile-Response'

/** `action` máy chủ so khớp (`mod-auth::turnstile::action`). */
export type TurnstileAction = 'email_start' | 'invite_code' | 'password_login'

interface RenderOptions {
  sitekey: string
  action?: string
  appearance?: 'always' | 'execute' | 'interaction-only'
  size?: 'normal' | 'flexible' | 'compact'
  language?: string
  callback?: (token: string) => void
  'error-callback'?: (code?: string) => boolean | void
  'expired-callback'?: () => void
  'timeout-callback'?: () => void
  'refresh-expired'?: 'auto' | 'manual' | 'never'
  'before-interactive-callback'?: () => void
  retry?: 'auto' | 'never'
}

export interface TurnstileApi {
  render(container: HTMLElement | string, options: RenderOptions): string | undefined
  remove(widgetId: string): void
  reset(widgetId?: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

/** Không lấy được token: script không tải được, Cloudflare báo lỗi, hoặc người dùng không bấm kịp. */
export class TurnstileError extends Error {
  constructor(public readonly reason: 'load' | 'challenge' | 'timeout') {
    super(`turnstile-${reason}`)
    this.name = 'TurnstileError'
  }
}

/** Câu hiện khi không lấy được token (cùng câu máy chủ trả khi token sai). */
export const TURNSTILE_FAILED_MESSAGE = 'Không xác minh được, thử lại'

let loading: Promise<TurnstileApi> | null = null

/** Nạp script một lần; lỗi thì bỏ thẻ script và cho lần sau thử lại. */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') return Promise.reject(new TurnstileError('load'))
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (loading) return loading
  const p = new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = TURNSTILE_SCRIPT_URL
    s.async = true
    s.defer = true
    s.dataset.turnstile = '1'
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new TurnstileError('load')))
    s.onerror = () => {
      s.remove()
      reject(new TurnstileError('load'))
    }
    document.head.appendChild(s)
  })
  loading = p.catch((e: unknown) => {
    loading = null
    throw e
  })
  return loading
}

/** Chỉ cho test: quên script đã nạp. */
export function __resetTurnstileForTests() {
  loading = null
}

/** Chờ token khi Cloudflare không cần người dùng bấm (thường < 2 s). */
export const TOKEN_TIMEOUT_MS = 20_000
/** Cloudflare hiện ô kiểm cần người dùng bấm ⇒ cho thêm thời gian. */
export const INTERACTIVE_TIMEOUT_MS = 120_000

/** Dựng một widget vào `container` và chờ token. Trả kèm id để gỡ sau khi dùng. `render` ném lỗi ⇒ `TurnstileError`. */
export function renderForToken(
  api: TurnstileApi,
  container: HTMLElement,
  siteKey: string,
  action: TurnstileAction,
  opts: { timeoutMs?: number; interactiveTimeoutMs?: number; onInteractive?: () => void } = {},
): { widgetId: string | undefined; token: Promise<string> } {
  const { timeoutMs = TOKEN_TIMEOUT_MS, interactiveTimeoutMs = INTERACTIVE_TIMEOUT_MS, onInteractive } = opts
  let widgetId: string | undefined
  const token = new Promise<string>((resolve, reject) => {
    let timer = setTimeout(() => reject(new TurnstileError('timeout')), timeoutMs)
    const done = (fn: () => void) => {
      clearTimeout(timer)
      fn()
    }
    try {
      widgetId = api.render(container, {
        sitekey: siteKey,
        action,
        appearance: 'interaction-only',
        size: 'flexible',
        language: 'vi',
        'refresh-expired': 'never',
        retry: 'never',
        callback: (t) => done(() => resolve(t)),
        'error-callback': () => {
          done(() => reject(new TurnstileError('challenge')))
          return true
        },
        'expired-callback': () => done(() => reject(new TurnstileError('timeout'))),
        'timeout-callback': () => done(() => reject(new TurnstileError('timeout'))),
        'before-interactive-callback': () => {
          clearTimeout(timer)
          timer = setTimeout(() => reject(new TurnstileError('timeout')), interactiveTimeoutMs)
          onInteractive?.()
        },
      })
    } catch {
      done(() => reject(new TurnstileError('challenge')))
    }
  })
  return { widgetId, token }
}

/** `checking`: đang lấy token (hiện dòng trạng thái); `interactive`: Cloudflare cần người dùng bấm ô kiểm. */
export type TurnstileStatus = 'off' | 'loading' | 'ready' | 'error' | 'checking' | 'interactive'

export interface UseTurnstile {
  /** Có site key (máy chủ bắt buộc token). */
  enabled: boolean
  /** Callback ref gắn vào `<div>` trong form: chỗ Cloudflare hiện ô kiểm khi cần người dùng bấm. */
  container: (el: HTMLDivElement | null) => void
  status: TurnstileStatus
  /**
   * Không có site key ⇒ `undefined` (máy chủ không bắt buộc). Lỗi ⇒ ném `TurnstileError`. `siteKey` truyền vào dùng thay
   * khoá của hook (vừa tải lại `/auth/methods`).
   */
  getToken: (action: TurnstileAction, siteKey?: string) => Promise<string | undefined>
  /** Gỡ widget sau mỗi lần gửi (token dùng một lần). */
  reset: () => void
  /** Nạp lại script sau khi tải lỗi. */
  retry: () => void
}

export function useTurnstile(siteKey: string | null | undefined): UseTurnstile {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const widgetRef = useRef<string | undefined>(undefined)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [phase, setPhase] = useState<'idle' | 'checking' | 'interactive'>('idle')
  const [attempt, setAttempt] = useState(0)
  const status: TurnstileStatus =
    phase !== 'idle' ? phase : siteKey ? loadState : 'off'

  useEffect(() => {
    if (!siteKey) return
    let alive = true
    loadTurnstile().then(
      () => alive && setLoadState('ready'),
      () => alive && setLoadState('error'),
    )
    return () => {
      alive = false
    }
  }, [siteKey, attempt])

  const reset = useCallback(() => {
    const id = widgetRef.current
    widgetRef.current = undefined
    if (id !== undefined) {
      try {
        window.turnstile?.remove(id)
      } catch {
        // widget đã bị gỡ cùng DOM
      }
    }
  }, [])

  useEffect(() => reset, [reset])

  const getToken = useCallback(
    async (action: TurnstileAction, override?: string) => {
      const key = override ?? siteKey
      if (!key) return undefined
      setPhase('checking')
      try {
        let api: TurnstileApi
        try {
          api = await loadTurnstile()
        } catch (e) {
          setLoadState('error')
          throw e
        }
        setLoadState('ready')
        reset()
        const el = containerRef.current
        if (!el) throw new TurnstileError('load')
        const { widgetId, token } = renderForToken(api, el, key, action, { onInteractive: () => setPhase('interactive') })
        widgetRef.current = widgetId
        try {
          return await token
        } catch (e) {
          reset()
          throw e
        }
      } finally {
        setPhase('idle')
      }
    },
    [siteKey, reset],
  )

  const retry = useCallback(() => {
    setLoadState('loading')
    setAttempt((n) => n + 1)
  }, [])

  const container = useCallback((el: HTMLDivElement | null) => {
    containerRef.current = el
  }, [])

  return { enabled: !!siteKey, container, status, getToken, reset, retry }
}

/** Lỗi 400 «Không xác minh được» của máy chủ (token thiếu/sai). */
export function isTurnstileRejection(err: unknown): boolean {
  const r = (err as { response?: { status?: number; data?: { message?: unknown } } })?.response
  return r?.status === 400 && r.data?.message === TURNSTILE_FAILED_MESSAGE
}

/**
 * Lấy token rồi gọi API; gọi xong (thành công hay lỗi) gỡ widget. Web chưa biết site key (`/auth/methods` lỗi lúc đầu)
 * mà máy chủ đòi token ⇒ tải lại site key qua `refreshSiteKey` rồi thử lại MỘT lần.
 */
export async function callWithTurnstile<T>(
  turnstile: UseTurnstile,
  action: TurnstileAction,
  call: (token: string | undefined) => Promise<T>,
  refreshSiteKey?: () => Promise<string | null>,
): Promise<T> {
  try {
    return await call(await turnstile.getToken(action))
  } catch (err) {
    if (!turnstile.enabled && refreshSiteKey && isTurnstileRejection(err)) {
      const key = await refreshSiteKey()
      if (key) {
        turnstile.reset()
        return await call(await turnstile.getToken(action, key))
      }
    }
    throw err
  } finally {
    turnstile.reset()
  }
}
