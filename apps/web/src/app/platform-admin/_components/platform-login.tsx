"use client"

import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { platformAdminApi, PlatformAdminError } from "@/lib/platform-admin-api"

/** Hai bước: nhập email quản trị ⇒ nhập mã 6 số nhận qua email. Email nào cũng nhận cùng một thông báo. */
export function PlatformLogin({ onDone }: { onDone: (email: string) => void }) {
  const [step, setStep] = useState<"email" | "code">("email")
  const [email, setEmail] = useState("")
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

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
          <p className="mt-1 text-sm text-muted-foreground">Đăng nhập bằng mã gửi qua email quản trị.</p>
        </div>
        {step === "email" ? (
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
