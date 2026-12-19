"use client"

import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { platformAdminApi, PlatformAdminError } from "@/lib/platform-admin-api"
import { logFrontendError } from "@/lib/fe-logger"

/**
 * Hai cách đăng nhập: (1) email quản trị ⇒ mã 8 số nhận qua email (email nào cũng nhận cùng một thông báo); (2) email + mật khẩu,
 * chỉ hiện khi máy chủ bật. Bật mật khẩu thì mở sẵn form mật khẩu, vẫn có nút chuyển sang mã email.
 */
export function PlatformLogin({ onDone }: { onDone: (email: string) => void }) {
  const [step, setStep] = useState<"email" | "code">("email")
  const [passwordOn, setPasswordOn] = useState<boolean | null>(null)
  const [mode, setMode] = useState<"password" | "otp">("otp")
  const [password, setPassword] = useState("")
  const [email, setEmail] = useState("")
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    platformAdminApi.methods().then((m) => {
      if (!live) return
      setPasswordOn(m.password)
      if (m.password) setMode("password")
    }).catch((e: unknown) => {
      // Không đọc được phương thức: vẫn hiện form mã qua email (mặc định), và báo lỗi để biết máy chủ trục trặc.
      if (live) setPasswordOn(false)
      logFrontendError(e, { component: 'platform-login', context: 'methods' })
    })
    return () => {
      live = false
    }
  }, [])

  async function loginWithPassword(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await platformAdminApi.passwordLogin(email.trim(), password)
      onDone(r.email)
    } catch (err) {
      setError(err instanceof PlatformAdminError ? err.message : "Có trục trặc, thử lại sau.")
      setBusy(false)
    }
  }

  async function sendCode(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await platformAdminApi.requestCode(email.trim())
      setInfo(r.message)
      setStep("code")
    } catch (err) {
      setError(err instanceof PlatformAdminError ? err.message : "Có trục trặc, thử lại sau.")
    } finally {
      setBusy(false)
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await platformAdminApi.verifyCode(email.trim(), code.trim())
      onDone(r.email)
    } catch (err) {
      setError(err instanceof PlatformAdminError ? err.message : "Có trục trặc, thử lại sau.")
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-5 rounded-[var(--radius)] border bg-card p-6 shadow-[var(--shadow-card)]">
        <div>
          <h1 className="text-xl font-semibold">Quản trị nền tảng</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {mode === "password" ? "Đăng nhập bằng email và mật khẩu quản trị." : "Đăng nhập bằng mã gửi qua email quản trị."}
          </p>
        </div>
        {passwordOn === null ? null : mode === "password" ? (
          <form onSubmit={loginWithPassword} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pa-email">Email quản trị</Label>
              <Input id="pa-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pa-password">Mật khẩu</Label>
              <Input id="pa-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="h-11" />
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <Button type="submit" className="h-11 w-full" disabled={busy || !email.trim() || !password}>
              Đăng nhập
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => {
                setMode("otp")
                setPassword("")
                setError(null)
              }}
            >
              Dùng mã gửi qua email
            </Button>
          </form>
        ) : step === "email" ? (
          <form onSubmit={sendCode} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="pa-email">Email quản trị</Label>
              <Input id="pa-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <Button type="submit" className="h-11 w-full" disabled={busy || !email.trim()}>
              Gửi mã
            </Button>
            {passwordOn && (
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  setMode("password")
                  setError(null)
                }}
              >
                Dùng mật khẩu
              </Button>
            )}
          </form>
        ) : (
          <form onSubmit={verify} className="space-y-4">
            {info && <p className="text-sm text-muted-foreground">{info}</p>}
            <div className="space-y-1.5">
              <Label htmlFor="pa-code">Mã 8 số</Label>
              <Input
                id="pa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                className="h-11 tracking-[0.4em]"
              />
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <Button type="submit" className="h-11 w-full" disabled={busy || code.length !== 8}>
              Đăng nhập
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => {
                setStep("email")
                setCode("")
                setError(null)
              }}
            >
              Đổi email hoặc gửi lại mã
            </Button>
          </form>
        )}
      </div>
    </main>
  )
}
