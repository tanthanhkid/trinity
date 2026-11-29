"use client"

import { useCallback, useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { platformAdminApi, PlatformAdminError } from "@/lib/platform-admin-api"
import { PlatformLogin } from "./platform-login"
import { PlatformUsers } from "./platform-users"

type Phase = { kind: "checking" } | { kind: "login" } | { kind: "in"; email: string }

export function PlatformAdminScreen() {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" })

  useEffect(() => {
    let live = true
    platformAdminApi
      .me()
      .then((r) => live && setPhase({ kind: "in", email: r.email }))
      .catch(() => live && setPhase({ kind: "login" }))
    return () => {
      live = false
    }
  }, [])

  const signOut = useCallback(async () => {
    try {
      await platformAdminApi.logout()
    } catch (e) {
      if (!(e instanceof PlatformAdminError)) throw e
    }
    setPhase({ kind: "login" })
  }, [])

  if (phase.kind === "checking") {
    return (
      <div className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground" role="status">
        <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> Đang tải...
      </div>
    )
  }
  if (phase.kind === "login") {
    return <PlatformLogin onDone={(email) => setPhase({ kind: "in", email })} />
  }
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Quản trị nền tảng</h1>
          <p className="text-sm text-muted-foreground">Đăng nhập: {phase.email}</p>
        </div>
        <Button variant="outline" onClick={() => void signOut()}>
          Đăng xuất
        </Button>
      </header>
      <PlatformUsers onSessionLost={() => setPhase({ kind: "login" })} />
    </main>
  )
}

export { Input, Label }
