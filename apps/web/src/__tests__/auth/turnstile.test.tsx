import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import {
  TURNSTILE_SCRIPT_URL,
  TurnstileError,
  __resetTurnstileForTests,
  loadTurnstile,
  useTurnstile,
  type TurnstileApi,
} from '@/lib/turnstile'
import { TurnstileSlot } from '@/components/auth/turnstile-slot'

/** Cloudflare Turnstile: nạp script khi có site key, lấy token ngay trước khi gửi, gỡ widget sau mỗi lần (token một lần). */

type Opts = Parameters<TurnstileApi['render']>[1]

function fakeTurnstile() {
  const widgets: { id: string; el: HTMLElement; opts: Opts }[] = []
  let n = 0
  const api: TurnstileApi = {
    render: vi.fn((el: HTMLElement | string, opts: Opts) => {
      const id = `w${++n}`
      widgets.push({ id, el: el as HTMLElement, opts })
      return id
    }),
    remove: vi.fn(),
    reset: vi.fn(),
  }
  return { api, widgets }
}

function scripts() {
  return Array.from(document.querySelectorAll<HTMLScriptElement>('script[data-turnstile]'))
}

beforeEach(() => {
  __resetTurnstileForTests()
  delete window.turnstile
  scripts().forEach((s) => s.remove())
})

afterEach(() => {
  delete window.turnstile
})

/** Màn thử: một nút gửi lấy token rồi "gọi API" (ghi lại), như EmailStep. */
function Harness({ siteKey, send }: { siteKey: string | null; send: (t: string | undefined) => Promise<void> }) {
  const turnstile = useTurnstile(siteKey)
  const [err, setErr] = useState('')
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        try {
          await send(await turnstile.getToken('email_start'))
        } catch (x) {
          setErr(x instanceof TurnstileError ? x.reason : 'khac')
        } finally {
          turnstile.reset()
        }
      }}
    >
      <TurnstileSlot turnstile={turnstile} />
      <span data-testid="status">{turnstile.status}</span>
      <span data-testid="err">{err}</span>
      <button type="submit">Gửi</button>
    </form>
  )
}

describe('useTurnstile', () => {
  it('không có site key: không nạp script, token undefined, không hiện khung', async () => {
    const send = vi.fn().mockResolvedValue(undefined)
    render(<Harness siteKey={null} send={send} />)
    expect(screen.getByTestId('status').textContent).toBe('off')
    expect(screen.queryByTestId('turnstile-slot')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
    await waitFor(() => expect(send).toHaveBeenCalledWith(undefined))
    expect(scripts()).toHaveLength(0)
  })

  it('có site key: nạp api.js?render=explicit một lần, render invisible với action, token dùng một lần rồi gỡ', async () => {
    const { api, widgets } = fakeTurnstile()
    const send = vi.fn().mockResolvedValue(undefined)
    render(<Harness siteKey="1x00000000000000000000AA" send={send} />)
    const [s] = scripts()
    expect(s.src).toBe(TURNSTILE_SCRIPT_URL)
    window.turnstile = api
    await act(async () => s.onload?.(new Event('load')))
    expect(screen.getByTestId('status').textContent).toBe('ready')

    // Lần 1: token lấy NGAY khi bấm gửi.
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
    await waitFor(() => expect(widgets).toHaveLength(1))
    const w1 = widgets[0]
    expect(w1.el).toBe(screen.getByTestId('turnstile-slot'))
    expect(w1.opts).toMatchObject({ sitekey: '1x00000000000000000000AA', action: 'email_start', appearance: 'interaction-only' })
    expect(send).not.toHaveBeenCalled()
    await act(async () => w1.opts.callback?.('token-1'))
    await waitFor(() => expect(send).toHaveBeenCalledWith('token-1'))
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('w1'))

    // Lần 2 (gửi lại): widget mới, token mới — không dùng lại token cũ.
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
    await waitFor(() => expect(widgets).toHaveLength(2))
    await act(async () => widgets[1].opts.callback?.('token-2'))
    await waitFor(() => expect(send).toHaveBeenLastCalledWith('token-2'))
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('w2'))
    expect(scripts()).toHaveLength(1)
  })

  it('Cloudflare báo lỗi thử thách: không gọi API, báo lỗi, gỡ widget', async () => {
    const { api, widgets } = fakeTurnstile()
    window.turnstile = api
    const send = vi.fn()
    render(<Harness siteKey="k" send={send} />)
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
    await waitFor(() => expect(widgets).toHaveLength(1))
    await act(async () => {
      widgets[0].opts['error-callback']?.('300030')
    })
    await waitFor(() => expect(screen.getByTestId('err').textContent).toBe('challenge'))
    expect(send).not.toHaveBeenCalled()
    expect(api.remove).toHaveBeenCalledWith('w1')
  })

  it('script không tải được: dòng báo nhỏ + nút Thử lại, nút gửi vẫn bấm được; thử lại thì nạp lại', async () => {
    const send = vi.fn()
    render(<Harness siteKey="k" send={send} />)
    const [s] = scripts()
    await act(async () => s.onerror?.(new Event('error')))
    expect(await screen.findByText('Chưa tải được bước kiểm tra chống spam.')).toBeTruthy()
    expect(scripts()).toHaveLength(0)
    const submit = screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement
    expect(submit.disabled).toBe(false)

    // Bấm gửi khi chưa tải được: hook thử nạp lại; lỗi tiếp thì báo, không gọi API.
    fireEvent.click(submit)
    await waitFor(() => expect(scripts()).toHaveLength(1))
    await act(async () => scripts()[0].onerror?.(new Event('error')))
    await waitFor(() => expect(screen.getByTestId('err').textContent).toBe('load'))
    expect(send).not.toHaveBeenCalled()

    // Thử lại: nạp script mới, tải được ⇒ hết dòng báo.
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }))
    await waitFor(() => expect(scripts()).toHaveLength(1))
    window.turnstile = fakeTurnstile().api
    await act(async () => scripts()[0].onload?.(new Event('load')))
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('ready'))
    expect(screen.queryByText('Chưa tải được bước kiểm tra chống spam.')).toBeNull()
  })

  it('loadTurnstile dùng lại window.turnstile có sẵn, không chèn script', async () => {
    const { api } = fakeTurnstile()
    window.turnstile = api
    await expect(loadTurnstile()).resolves.toBe(api)
    expect(scripts()).toHaveLength(0)
  })
})
