"use client"

import { useEffect, useState } from "react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { useRouter, useSearchParams } from "next/navigation"
import { AlertTriangle, ChevronRight, Inbox, Loader2, Megaphone, MessagesSquare, Plus } from "lucide-react"
import { toast } from "sonner"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorState } from "@/components/ui/error-state"
import { cn } from "@/lib/utils"
import { usePermissions } from "@/lib/rbac"
import { useAuthStore } from "@/store/auth"
import { FacebookPageDesktop, FacebookPageMobile, useIsWide } from "./facebook-page-view"
import { STATE_LABEL, STATE_TONE, pageState } from "./facebook-page-state"
import { facebookResultMessage, goToFacebookDialog, useFacebookPageMutations, useFacebookPages, useFacebookStatus } from "./use-facebook"
import { useAssignableUsers, useContactSourceOptions } from "./use-webhooks"
import { apiErrorMessage, type SimpleOption } from "./webhook-types"
import { legacyFacebookHref } from "@/app/(dashboard)/marketing/_components/marketing-nav"

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex flex-wrap gap-x-2 text-xs"><span className="text-muted-foreground">{k}</span><code className="break-all rounded bg-muted px-1">{v}</code></div>
}

type FbStatus = NonNullable<ReturnType<typeof useFacebookStatus>["data"]>

/** Máy chủ đã đủ cấu hình để khách bấm Kết nối: không cần hiện app id, webhook hay quyền cho khách. */
export function facebookReady(s: FbStatus) {
  return s.configured && s.verify_token_set && s.secret_key_configured
}

export function SetupHelp({ s, admin }: { s: FbStatus; admin: boolean }) {
  if (facebookReady(s)) return null
  // Khách (không phải quản trị) không cần thấy tên biến môi trường hay cách khai ứng dụng Meta.
  if (!admin) {
    return (
      <Card>
        <CardContent className="py-4 text-sm" data-testid="fb-not-ready">
          <p className="flex items-start gap-2 text-amber-700"><AlertTriangle className="mt-0.5 size-4 shrink-0" />Kết nối Facebook chưa sẵn sàng trên hệ thống này. Bạn liên hệ quản trị viên để được bật.</p>
        </CardContent>
      </Card>
    )
  }
  const missing = [
    !s.app_id_set && "FACEBOOK_APP_ID",
    !s.app_secret_set && "FACEBOOK_APP_SECRET",
    !s.base_url_set && "INTEGRATIONS_PUBLIC_BASE_URL",
    !s.verify_token_set && "FACEBOOK_WEBHOOK_VERIFY_TOKEN",
    !s.secret_key_configured && "INTEGRATIONS_SECRET_KEY",
  ].filter(Boolean) as string[]
  return (
    <Card>
      <CardContent className="space-y-2 py-4 text-sm">
        {missing.length > 0 && (
          <p className="flex items-start gap-2 text-amber-700"><AlertTriangle className="mt-0.5 size-4 shrink-0" /><span>Máy chủ chưa cấu hình: {missing.map((m) => <code key={m} className="mr-1 rounded bg-muted px-1">{m}</code>)}</span></p>
        )}
        <p className="text-xs text-muted-foreground">Trong Meta for Developers (ứng dụng Facebook của công ty), khai các giá trị sau:</p>
        {s.webhook_url && <Row k="Callback URL của Webhooks (Page):" v={s.webhook_url} />}
        {s.oauth_redirect_uri && <Row k="Valid OAuth Redirect URI:" v={s.oauth_redirect_uri} />}
        <p className="text-xs text-muted-foreground">Đăng ký trường webhook <code>messages</code>, <code>messaging_postbacks</code>, <code>messaging_referrals</code> (link/QR mở chat), <code>leadgen</code>{s.comment_automation && <>, <code>feed</code></>}. {s.login_for_business ? <>Quyền do cấu hình Facebook Login for Business quyết định (<code>FACEBOOK_LOGIN_CONFIG_ID</code>).</> : <>Quyền cần: <code>{s.scopes.join(", ")}</code>.</>} Chế độ Live cần Meta duyệt App Review.</p>
      </CardContent>
    </Card>
  )
}

/**
 * Quay về từ hộp thoại Facebook (`?facebook=connected|cancelled|error…`) ⇒ báo kết quả; link cũ `?tab=` của công cụ marketing
 * ⇒ chuyển sang Marketing. Dùng ở cả danh sách Fanpage và màn cài đặt từng Page. Trả `true` khi đang chuyển hướng link cũ.
 */
export function useFacebookReturn(): boolean {
  const params = useSearchParams()
  const router = useRouter()
  const legacy = legacyFacebookHref(new URLSearchParams(params.toString()))
  useEffect(() => {
    if (legacy) router.replace(legacy)
  }, [legacy, router])
  const result = params.get("facebook")
  const reason = params.get("reason")
  useEffect(() => {
    if (result === "connected") {
      const n = Number(params.get("pages") ?? 0)
      const posting = Number(params.get("posting") ?? 0)
      const failed = Number(params.get("failed") ?? 0)
      toast.success(`Đã kết nối ${n} Page` + (posting > 0 ? `, ${posting} Page dùng được cả để đăng bài` : ""))
      const notice = params.get("notice")
      // `notice`: Page vừa chuyển từ công ty khác sang (thông tin, không phải lỗi).
      if (notice) toast.message(notice, { duration: 15000 })
      if (failed > 0) toast.error(`${failed} Page chưa kết nối được (có thể thiếu quyền quản trị Page). Bạn thử lại sau.`)
    } else {
      const m = facebookResultMessage(result, reason, params.get("notice"))
      if (m) (m.kind === "info" ? toast.message : toast.error)(m.text)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result])
  return !!legacy
}

/**
 * Kết nối › Fanpage › cài đặt nhận khách của từng Page (công tắc, người nhận khách, nguồn khách, kiểm tra lại, ngắt).
 * Danh sách Fanpage (trạng thái, quyền, nối lại, gỡ) ở `connections/_components/facebook-pages.tsx`.
 */
export function FacebookPanel({ initialPageId }: { initialPageId?: number } = {}) {
  const { can } = usePermissions()
  const me = useAuthStore((s) => s.user)
  const isAdmin = useAuthStore((s) => s.isAdmin)
  const status = useFacebookStatus(true)
  const pages = useFacebookPages(true)
  const m = useFacebookPageMutations()
  const canTransfer = can("contacts.transfer")
  const roster = useAssignableUsers(canTransfer)
  const sources = useContactSourceOptions(true)
  const wide = useIsWide()
  const [selId, setSelId] = useState<number | null>(initialPageId ?? null)
  const legacy = useFacebookReturn()
  const assignees: SimpleOption[] = canTransfer ? (roster.data ?? []) : me ? [{ id: me.id, label: me.full_name }] : []

  function connect() {
    m.connect.mutate(undefined, { onSuccess: goToFacebookDialog, onError: (e) => toast.error(apiErrorMessage(e, "Không mở được hộp thoại Facebook")) })
  }

  const allPages = pages.data ?? []
  // Mở thẳng `?page=<id>` của Page không còn (hoặc thuộc công ty khác) ⇒ về danh sách Fanpage thay vì hiện nhầm Page khác.
  const missing = initialPageId !== undefined && pages.isSuccess && !allPages.some((p) => p.id === initialPageId)
  const router = useRouter()
  useEffect(() => {
    if (missing) router.replace("/connections")
  }, [missing, router])
  // Đang chuyển về danh sách ⇒ không vẽ nhầm Page khác.
  const selected = missing ? undefined : (allPages.find((p) => p.id === selId) ?? allPages[0])
  /** Đổi Page ở thanh tab: mở từ `?page=` thì cập nhật URL theo (link chia sẻ / Back đúng Page). */
  const pick = (id: number) => {
    setSelId(id)
    if (initialPageId !== undefined) router.replace(`/connections?muc=facebook&page=${id}`, { scroll: false })
  }
  // Trang này chỉ là cấu hình. Tin Messenger đọc và trả lời ở Hộp thư; công cụ marketing nằm ở Marketing — hai nút mở riêng.
  const marketingLink = (
    <Link href="/marketing" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-ax-primary-ink hover:underline" data-testid="fb-marketing-link">
      <Megaphone className="size-4" aria-hidden />Công cụ marketing (bình luận tự động, link/QR, kịch bản, gửi hàng loạt) → Marketing
    </Link>
  )
  const openInbox = (
    <Link href="/inbox?kenh=facebook" className={buttonVariants({ variant: "ax-secondary", size: "ax" })}>
      <Inbox className="size-4" aria-hidden />Mở Hộp thư
    </Link>
  )
  const detailProps = selected && { page: selected, assignees, sources: sources.data ?? [], canPickAssignee: canTransfer || assignees.length > 1, onReconnect: connect, reconnecting: m.connect.isPending }
  const connectDisabled = !status.data?.configured || !status.data.secret_key_configured || m.connect.isPending
  const mobilePages = !wide

  return (
    <div className="space-y-4">
      {!mobilePages && (
        <header className="space-y-3">
          <div className="flex items-center gap-2 text-[13px] text-ax-ink-2">
            <Link href="/connections" className="hover:underline">Kết nối Facebook</Link><span aria-hidden>/</span><span className="text-ax-ink">Cài đặt nhận khách</span>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="ax-text-title">Cài đặt nhận khách</h1>
              <p className="mt-1 text-sm text-ax-ink-2">Bật/tắt nhận tin, người nhận khách đầu tiên và nguồn khách của từng Fanpage.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {openInbox}
              <Button variant="ax-secondary" size="ax" onClick={connect} disabled={connectDisabled}>{m.connect.isPending && <Loader2 className="size-4 animate-spin" />}Thêm Fanpage</Button>
            </div>
          </div>
        </header>
      )}
      {!mobilePages && marketingLink}

      {legacy ? null : (
        <>
          {status.isLoading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Đang kiểm tra cấu hình...</div>}
          {status.isError && <ErrorState compact title="Không đọc được cấu hình Facebook" error={status.error} onRetry={() => void status.refetch()} retrying={status.isFetching} />}
          {status.data && <SetupHelp s={status.data} admin={isAdmin} />}
          {missing && <Skeleton className="h-64 w-full rounded-2xl" data-testid="fb-page-missing" />}
          {pages.isLoading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Đang tải...</div>}
          {pages.isError && <ErrorState compact title="Không tải được danh sách Fanpage" error={pages.error} onRetry={() => void pages.refetch()} retrying={pages.isFetching} />}
          {pages.isSuccess && allPages.length === 0 && (
            <EmptyState module="connections" variant="ax" icon={MessagesSquare} title="Chưa kết nối Fanpage nào" message='Bấm "Kết nối Fanpage" rồi chọn Page trong hộp thoại Facebook. Mỗi người nhắn vào Page thành một khách hàng; khách gửi form Lead Ads cũng tự thành khách hàng.'
              action={<Button variant="ax-primary" size="ax" onClick={connect} disabled={connectDisabled}>{m.connect.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}Kết nối Fanpage</Button>} />
          )}
          {allPages.length > 0 && wide && !missing && (
            <div role="tablist" aria-label="Fanpage đã kết nối" className="flex flex-wrap gap-2">
              {allPages.map((p) => {
                const st = pageState(p)
                const on = p.id === selected?.id
                const dot = { ok: "bg-ax-success", bad: "bg-ax-danger", off: "bg-ax-ink-3", warn: "bg-ax-warn" }[STATE_TONE[st]]
                return (
                  <button key={p.id} type="button" role="tab" aria-selected={on} onClick={() => pick(p.id)} className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-ax-field border pr-4 pl-3.5 text-sm font-semibold text-ax-ink outline-none focus-visible:shadow-[var(--ax-focus-ring)]", on ? "border-ax-primary bg-ax-primary-soft" : "border-ax-line bg-ax-surface hover:bg-ax-hover")}>
                    <span aria-hidden className={cn("size-[9px] rounded-full", dot)} />{p.name}<span className="text-[12px] font-medium text-ax-ink-2">{STATE_LABEL[st]}</span>
                  </button>
                )
              })}
            </div>
          )}
          {detailProps && wide && <FacebookPageDesktop key={detailProps.page.id} {...detailProps} />}
          {detailProps && !wide && (
            <>
              {allPages.length > 1 && (
                <div role="tablist" aria-label="Fanpage đã kết nối" className="-mb-2 flex gap-2 overflow-x-auto px-4 pt-3">
                  {allPages.map((p) => <button key={p.id} type="button" role="tab" aria-selected={p.id === selected?.id} onClick={() => pick(p.id)} className={cn("min-h-11 shrink-0 cursor-pointer rounded-full border px-4 text-sm font-semibold", p.id === selected?.id ? "border-ax-primary bg-ax-primary-soft text-ax-primary-ink" : "border-ax-line bg-ax-surface text-ax-ink")}>{p.name}</button>)}
                </div>
              )}
              <FacebookPageMobile key={detailProps.page.id} {...detailProps} backHref="/connections" />
              <div className="mx-4 rounded-ax-card bg-ax-surface px-4 shadow-ax-card">
                <Link href="/marketing" className="flex min-h-14 w-full items-center text-left text-[15px] font-semibold outline-none focus-visible:shadow-[var(--ax-focus-ring)]"><span className="flex-1">Công cụ marketing → Marketing</span><ChevronRight className="size-4 text-ax-ink-3" aria-hidden /></Link>
                {/* Thiết kế điện thoại không vẽ «Thêm Fanpage» — giữ chức năng nối thêm Page ở cuối danh sách công cụ. */}
                <button type="button" onClick={connect} disabled={connectDisabled} className="flex min-h-14 w-full cursor-pointer items-center gap-2 border-t border-ax-divider text-left text-[15px] font-semibold text-ax-primary-ink outline-none focus-visible:shadow-[var(--ax-focus-ring)] disabled:cursor-not-allowed disabled:opacity-60">
                  {m.connect.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}<span className="flex-1">Thêm Fanpage</span>
                </button>
              </div>
              <div className="mx-4">
                <Link href="/inbox?kenh=facebook" className={cn(buttonVariants({ variant: "ax-secondary", size: "ax" }), "w-full")}>
                  <Inbox className="size-4" aria-hidden />Mở Hộp thư
                </Link>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
