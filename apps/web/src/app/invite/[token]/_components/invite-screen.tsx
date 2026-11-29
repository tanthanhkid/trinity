"use client"

import { useEffect, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { useQueryClient } from "@tanstack/react-query"
import { CircleAlert, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { OtpInput, isCompleteCode } from "@/components/auth/otp-input"
import { TurnstileSlot } from "@/components/auth/turnstile-slot"
import { TURNSTILE_FAILED_MESSAGE, TurnstileError, callWithTurnstile, isTurnstileRejection, useTurnstile } from "@/lib/turnstile"
import { getLoginMethods, googleStartUrl, logout, sendInvitationCode, type LoginMethods } from "@/lib/auth-api"
import { serverSentence, describeError } from "@/lib/error-messages"
import { acceptInvite, enterOrgSession, getInvitePreview, maskEmail, type InvitePreview } from "@/lib/org-api"
import { useAuthStore } from "@/store/auth"

type Phase = { kind: "loading" } | { kind: "ready"; invite: InvitePreview } | { kind: "gone"; message: string }

const nameSchema = z.object({ full_name: z.string().trim().min(2, "Họ tên tối thiểu 2 ký tự").max(200) })
type NameValues = z.infer<typeof nameSchema>

/** Trạng thái của người đang mở link so với email được mời. */
export type InviteViewer = "anonymous" | "match" | "mismatch"

export function viewerState(email: string | null | undefined, emailMasked: string): InviteViewer {
  if (!email) return "anonymous"
  return maskEmail(email.trim().toLowerCase()) === emailMasked.toLowerCase() ? "match" : "mismatch"
}

/**
 * Nhận lời mời vào tổ chức (trang công khai). Đang đăng nhập đúng email được mời → «Tham gia»; chưa đăng nhập → Google
 * hoặc mã 6 số gửi tới email được mời (rồi tự vào); đăng nhập sai email → báo rõ, nút đăng xuất. Nhận xong vào thẳng tổ chức.
 */
export function InviteScreen({ token }: { token: string }) {
  const hydrated = useAuthStore((s) => s._hasHydrated)
  const me = useAuthStore((s) => s.user)
  const accessToken = useAuthStore((s) => s.accessToken)
  const clearAuth = useAuthStore((s) => s.clearAuth)
  const queryClient = useQueryClient()
  const [phase, setPhase] = useState<Phase>({ kind: "loading" })
  const [methods, setMethods] = useState<LoginMethods | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    getInvitePreview(token)
      .then((invite) => alive && setPhase({ kind: "ready", invite }))
      .catch((err: unknown) => {
        if (!alive) return
        setPhase({ kind: "gone", message: serverSentence(err) ?? "Link mời không dùng được. Hãy nhờ Quản trị viên gửi link mới." })
      })
    void getLoginMethods().then((m) => alive && setMethods(m))
    return () => {
      alive = false
    }
  }, [token])

  function fail(err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status
    if (status === 410) setPhase({ kind: "gone", message: serverSentence(err) ?? "Link mời không còn hiệu lực." })
    else if (status === 403) setError(serverSentence(err) ?? "Lời mời này dành cho email khác. Hãy đăng xuất và dùng đúng email được mời.")
    else setError(describeError(err, "Chưa nhận được lời mời"))
  }

  async function join() {
    setBusy(true)
    setError(null)
    try {
      enterOrgSession(await acceptInvite(token))
    } catch (err) {
      fail(err)
      setBusy(false)
    }
  }

  async function switchAccount() {
    setBusy(true)
    await logout(clearAuth)
    queryClient.clear()
    window.location.reload()
  }

  const ready = phase.kind === "ready" && hydrated && methods !== undefined
  const viewer: InviteViewer = phase.kind === "ready" && accessToken ? viewerState(me?.email, phase.invite.email_masked) : "anonymous"

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6 max-sm:items-start max-sm:pt-[8dvh]">
      <div className="w-full max-w-sm space-y-6" data-testid="invite-screen">
        {(phase.kind === "loading" || (phase.kind === "ready" && !ready)) && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Đang kiểm tra lời mời...
          </div>
        )}

        {phase.kind === "gone" && (
          <div className="space-y-4">
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">Lời mời không dùng được</h1>
            <div role="alert" className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">{phase.message}</div>
            <Link href="/login" className="text-sm font-medium text-primary hover:underline">Về trang đăng nhập</Link>
          </div>
        )}

        {phase.kind === "ready" && ready && (
          <>
            <InviteHeader invite={phase.invite} />
            {viewer === "match" && (
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">Bạn đang đăng nhập bằng <span className="font-medium text-foreground">{me?.email}</span>.</p>
                {error && <InviteError message={error} />}
                <Button className="h-11 w-full rounded-lg text-[15px]" disabled={busy} onClick={() => void join()}>
                  {busy ? "Đang tham gia..." : "Tham gia"}
                </Button>
              </div>
            )}
            {viewer === "mismatch" && (
              <div className="space-y-4">
                <div role="alert" data-testid="invite-mismatch" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  Lời mời này gửi tới <b>{phase.invite.email_masked}</b>, nhưng bạn đang đăng nhập bằng <b>{me?.email}</b>. Hãy đăng xuất rồi đăng nhập bằng đúng email được mời.
                </div>
                <Button variant="outline" className="h-11 w-full rounded-lg text-[15px]" disabled={busy} onClick={() => void switchAccount()}>
                  Đăng xuất và dùng email được mời
                </Button>
              </div>
            )}
            {viewer === "anonymous" && (
              <SignInToJoin token={token} invite={phase.invite} methods={methods} error={error} setError={setError} onFail={fail} />
            )}
          </>
        )}
      </div>
    </div>
  )
}

function InviteHeader({ invite }: { invite: InvitePreview }) {
  return (
    <div className="space-y-2">
      <h1 className="text-[22px] font-semibold tracking-tight text-foreground">Tham gia {invite.org.name}</h1>
      <p className="text-sm text-muted-foreground">
        {invite.inviter_name ? <><span className="font-medium text-foreground">{invite.inviter_name}</span> mời bạn</> : "Bạn được mời"} vào tổ chức{" "}
        <span className="font-medium text-foreground">{invite.org.name}</span> với vai trò <span className="font-medium text-foreground">{invite.role_name}</span>.
        Lời mời gửi tới <span className="font-medium text-foreground">{invite.email_masked}</span>.
      </p>
    </div>
  )
}

function SignInToJoin({
  token,
  invite,
  methods,
  error,
  setError,
  onFail,
}: {
  token: string
  invite: InvitePreview
  methods: LoginMethods | null | undefined
  error: string | null
  setError: (m: string | null) => void
  onFail: (err: unknown) => void
}) {
  const [sent, setSent] = useState<{ name: string; masked: string } | null>(null)
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [left, setLeft] = useState(0)
  const [botError, setBotError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const [siteKey, setSiteKey] = useState<string | null>(methods?.turnstile_site_key ?? null)
  const turnstile = useTurnstile(siteKey)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<NameValues>({ resolver: zodResolver(nameSchema), defaultValues: { full_name: "" } })

  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => setLeft((v) => v - 1), 1000)
    return () => clearTimeout(t)
  }, [left])

  async function refreshSiteKey() {
    const m = await getLoginMethods([])
    const key = m?.turnstile_site_key ?? null
    if (key) setSiteKey(key)
    return key
  }

  async function send(values: NameValues) {
    setError(null)
    setBotError(null)
    try {
      const r = await callWithTurnstile(turnstile, "invite_code", (t) => sendInvitationCode(token, t), refreshSiteKey)
      setSent({ name: values.full_name.trim(), masked: r.email })
      setLeft(r.resend_after ?? 30)
      setCode("")
    } catch (err) {
      if (err instanceof TurnstileError || isTurnstileRejection(err)) setBotError(TURNSTILE_FAILED_MESSAGE)
      else onFail(err)
    }
  }

  async function join(value: string) {
    if (!sent || inFlight.current || !isCompleteCode(value)) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      enterOrgSession(await acceptInvite(token, { code: value, full_name: sent.name }))
    } catch (err) {
      inFlight.current = false
      setCode("")
      onFail(err)
      setBusy(false)
    }
  }

  const googleOn = methods?.google_enabled === true
  const emailOn = methods?.email_login_enabled === true

  return (
    <div className="space-y-5">
      {googleOn && (
        <a
          href={googleStartUrl(`/invite/${encodeURIComponent(token)}`)}
          className="flex h-11 w-full items-center justify-center rounded-lg border bg-card text-[15px] font-medium transition-colors hover:bg-muted"
        >
          Tiếp tục với Google
        </a>
      )}
      {googleOn && emailOn && <p className="text-center text-xs text-muted-foreground">hoặc nhận mã qua email</p>}

      {emailOn && !sent && (
        <form className="space-y-4" method="post" onSubmit={handleSubmit(send)}>
          {!invite.has_account && (
            <div className="space-y-2">
              <Label htmlFor="full_name">Họ tên của bạn</Label>
              <Input id="full_name" autoComplete="name" placeholder="Nguyễn Văn A" className="h-11 rounded-lg" {...register("full_name")} />
              {errors.full_name && <p className="text-sm text-destructive">{errors.full_name.message}</p>}
            </div>
          )}
          {invite.has_account && <input type="hidden" {...register("full_name")} value="Thành viên" />}
          {error && <InviteError message={error} />}
          {botError && <InviteError message={botError} />}
          <TurnstileSlot turnstile={turnstile} />
          <Button type="submit" disabled={isSubmitting} className="h-11 w-full rounded-lg text-[15px]">
            {isSubmitting ? "Đang gửi mã..." : "Gửi mã xác nhận"}
          </Button>
        </form>
      )}

      {emailOn && sent && (
        <form
          className="space-y-4"
          method="post"
          onSubmit={(e) => {
            e.preventDefault()
            void join(code)
          }}
        >
          <p className="text-sm text-muted-foreground">Đã gửi mã tới <span className="font-medium text-foreground">{sent.masked}</span>, nhập mã để vào tổ chức.</p>
          <OtpInput value={code} onChange={setCode} onComplete={(v) => void join(v)} disabled={busy} invalid={!!error} autoFocus />
          {error && <InviteError message={error} />}
          <Button type="submit" disabled={busy || !isCompleteCode(code)} className="h-11 w-full rounded-lg text-[15px]">
            {busy ? "Đang tham gia..." : "Tham gia"}
          </Button>
          <div className="text-right text-sm">
            {left > 0 ? (
              <span className="text-muted-foreground" aria-live="polite">Gửi lại sau {left} s</span>
            ) : (
              <button type="button" className="min-h-11 font-medium text-primary hover:underline" onClick={() => void send({ full_name: sent.name })}>Gửi lại mã</button>
            )}
          </div>
          <TurnstileSlot turnstile={turnstile} />
        </form>
      )}

      {methods !== undefined && !googleOn && !emailOn && (
        <div role="alert" className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
          Bản cài đặt này chưa bật đăng nhập bằng email hay Google. Hãy <Link href="/login" className="font-medium text-primary hover:underline">đăng nhập</Link> bằng email được mời rồi mở lại link này.
        </div>
      )}
      <p className="text-center text-sm text-muted-foreground">
        Đã có tài khoản? <Link href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} className="font-medium text-primary hover:underline">Đăng nhập</Link>
      </p>
    </div>
  )
}

function InviteError({ message }: { message: string }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg bg-destructive px-4 py-3 text-sm text-white">
      <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  )
}
