"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { useMutation, useQuery } from "@tanstack/react-query"
import { CircleAlert, Loader2, LogOut, Plus } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { CreateOrgDialog } from "@/components/org/org-dialogs"
import { acceptPendingInvitation, createFirstOrg, getNoOrgOverview, logoutNoOrg, type NoOrgInvitation, type NoOrgOverview } from "@/lib/auth-api"
import { errorMessage } from "@/lib/error-messages"
import { enterOrgSession } from "@/lib/org-api"
import { useAuthStore } from "@/store/auth"
import { useAppDocumentTheme } from "@/hooks/use-app-shell"
import { appFont } from "@/lib/app-font"
import { LoginBrandPanel } from "../../login/_components/login-brand-panel"

/** Dòng "còn tạo được N công ty" theo gói: nói rõ vì sao nút Tạo bị tắt khi hết chỗ. */
export function companyAllowance(o: Pick<NoOrgOverview, "plan" | "can_create" | "companies_left">): string {
  const { label, company_limit } = o.plan
  if (o.can_create) {
    return o.companies_left === 1 ? `Gói ${label}: bạn tạo được thêm 1 công ty.` : `Gói ${label}: bạn tạo được thêm ${o.companies_left} công ty.`
  }
  return company_limit === null
    ? `Bạn đã làm chủ số công ty tối đa cho mỗi tài khoản.`
    : `Gói ${label} chỉ cho làm chủ ${company_limit} công ty và bạn đã dùng hết. Hãy nhận lời mời vào công ty khác, hoặc nâng gói để tạo thêm.`
}

/**
 * Màn «Chưa có công ty»: tài khoản đăng nhập đúng nhưng không còn công ty hoạt động nào (đã rời, bị xoá, bị khoá, công ty bị xoá).
 * Phiên ở đây dùng token riêng, chỉ gọi được `/auth/no-org/*`: xem gói, tạo công ty, nhận lời mời đang chờ, đăng xuất.
 */
export function NoOrgScreen() {
  const router = useRouter()
  useAppDocumentTheme(appFont.variable)
  const hydrated = useAuthStore((s) => s._hasHydrated)
  const token = useAuthStore((s) => s.accessToken)
  const noOrg = useAuthStore((s) => s.noOrg)
  const user = useAuthStore((s) => s.user)
  const clearAuth = useAuthStore((s) => s.clearAuth)
  const [creating, setCreating] = useState(false)

  // Chưa đăng nhập ⇒ về đăng nhập; đang có công ty bình thường ⇒ không có việc ở đây.
  useEffect(() => {
    if (!hydrated) return
    if (!token) router.replace("/login")
    else if (!noOrg) router.replace("/dashboard")
  }, [hydrated, token, noOrg, router])

  const ready = hydrated && !!token && noOrg
  const overview = useQuery({ queryKey: ["no-org", "me"], queryFn: getNoOrgOverview, enabled: ready, retry: false })
  const accept = useMutation({
    mutationFn: (id: number) => acceptPendingInvitation(id),
    onSuccess: (res) => enterOrgSession(res),
    onError: (e) => {
      toast.error(errorMessage(e, "Chưa nhận được lời mời"))
      void overview.refetch()
    },
  })
  const [leaving, setLeaving] = useState(false)
  async function signOut() {
    setLeaving(true)
    await logoutNoOrg(clearAuth)
    window.location.assign("/login")
  }

  const o = overview.data
  const email = o?.user.email ?? user?.email
  const name = o?.user.full_name ?? user?.full_name

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <LoginBrandPanel />
      <div className="relative flex items-center justify-center bg-background p-6 max-sm:items-start max-sm:pt-[8dvh] sm:p-10">
        <div className="relative w-full max-w-md space-y-6">
          <div className="space-y-2">
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">Bạn chưa thuộc công ty nào</h1>
            {email && (
              <p className="text-sm text-muted-foreground" data-testid="no-org-account">
                Đang đăng nhập bằng <b className="font-medium text-foreground">{name || email}</b>
                {name ? <> ({email})</> : null}
              </p>
            )}
          </div>

          {o?.locked_org && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-foreground">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
              <span>
                Bạn đang bị quản trị công ty <b>{o.locked_org}</b> tạm khoá. Hãy liên hệ quản trị công ty đó để được mở khoá.
              </span>
            </div>
          )}

          {overview.isLoading || (!ready && hydrated) ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Đang tải...
            </div>
          ) : overview.isError ? (
            <div role="alert" className="rounded-lg bg-destructive px-4 py-3 text-sm text-white">
              {errorMessage(overview.error, "Chưa tải được thông tin tài khoản")}{" "}
              <button type="button" className="underline" onClick={() => void overview.refetch()}>Thử lại</button>
            </div>
          ) : o ? (
            <>
              <section className="space-y-3 rounded-xl border p-4">
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold">Tạo công ty của riêng bạn</h2>
                  <p className="text-sm text-muted-foreground" data-testid="no-org-allowance">{companyAllowance(o)}</p>
                </div>
                <Button className="h-11 w-full" disabled={!o.can_create} onClick={() => setCreating(true)}>
                  <Plus className="mr-2 size-4" aria-hidden /> Tạo công ty
                </Button>
              </section>

              <section className="space-y-3 rounded-xl border p-4" aria-labelledby="no-org-invites">
                <h2 id="no-org-invites" className="text-sm font-semibold">Lời mời đang chờ bạn</h2>
                {o.invitations.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Chưa có lời mời nào gửi tới {email}. Khi quản trị công ty mời bạn, lời mời sẽ hiện ở đây.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {o.invitations.map((inv) => (
                      <InvitationRow key={inv.id} inv={inv} pending={accept.isPending && accept.variables === inv.id} disabled={accept.isPending} onAccept={() => accept.mutate(inv.id)} />
                    ))}
                  </ul>
                )}
              </section>
            </>
          ) : null}

          <Button variant="outline" className="h-11 w-full" disabled={leaving} onClick={() => void signOut()}>
            <LogOut className="mr-2 size-4" aria-hidden /> Đăng xuất
          </Button>
        </div>
      </div>
      {creating && <CreateOrgDialog onClose={() => setCreating(false)} create={createFirstOrg} />}
    </div>
  )
}

function InvitationRow({ inv, pending, disabled, onAccept }: { inv: NoOrgInvitation; pending: boolean; disabled: boolean; onAccept: () => void }) {
  return (
    <li className="flex items-center gap-3 rounded-lg bg-muted/40 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{inv.org_name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {inv.invited_by_name ? `${inv.invited_by_name} mời bạn làm ` : "Mời bạn làm "}
          {inv.role_name.toLowerCase()}
        </div>
      </div>
      <Button size="sm" className="h-9" disabled={disabled} onClick={onAccept}>
        {pending ? "Đang vào..." : "Nhận lời mời"}
      </Button>
    </li>
  )
}
