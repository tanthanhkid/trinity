"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Check, Copy, Loader2, Minus, Plus, RefreshCw, Settings2, SlidersHorizontal, X } from "lucide-react"
import { toast } from "sonner"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorState } from "@/components/ui/error-state"
import { UNDO_TOAST_DURATION, showUndoToast } from "@/components/ui/undo-toast"
import { useScreenAgent, type ScreenAgentDef } from "@/components/fb/screen-agent"
import apiClient from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { useAuthStore } from "@/store/auth"
import { SetupHelp, useFacebookReturn } from "@/app/(dashboard)/settings/_components/integrations/facebook-panel"
import {
  FB_KEYS,
    goToFacebookDialog,
  useAdminGuide,
  useFacebookPageMutations,
  useFacebookPages,
  useFacebookStatus,
  type FacebookPageView,
} from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { apiErrorMessage } from "@/app/(dashboard)/settings/_components/integrations/webhook-types"
import {
  ADVANCED_HREF,
  FANPAGE_STATUS_LABEL,
  FANPAGE_STATUS_TONE,
  fanpageGrants,
  fanpageNote,
  fanpageStatus,
  pageSettingsHref,
  sortFanpages,
  type FanpageTone,
  type GrantState,
} from "./fanpage-status"

const TONE_TEXT: Record<FanpageTone, string> = { ok: "text-ax-ink-2", warn: "text-ax-warn", bad: "text-ax-danger", off: "text-ax-ink-3" }
const TONE_DOT: Record<FanpageTone, string> = { ok: "bg-ax-success", warn: "bg-ax-warn", bad: "bg-ax-danger", off: "bg-ax-ink-3" }
const GRANT_CLASS: Record<GrantState, string> = {
  co: "bg-ax-success-soft text-ax-success",
  mat: "bg-ax-danger-soft text-ax-danger",
  chua: "bg-ax-sunken text-ax-ink-2",
}

function FacebookMark({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center rounded-full bg-[#1877F2] text-[17px] font-bold text-white", className)}>
      f
    </span>
  )
}

/** «Cách sửa» của Page mất quyền: hai bước tự nối lại + tin soạn sẵn nhờ quản trị Page (máy chủ chỉ soạn, không gửi gì). */
function FixGuide({ page }: { page: FacebookPageView }) {
  const guide = useAdminGuide(page.id)
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (!guide.data) return
    try {
      await navigator.clipboard.writeText(guide.data.text)
      setCopied(true)
      toast.success("Đã chép tin — gửi cho quản trị Fanpage")
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Không chép được — chọn và chép tin bằng tay")
    }
  }
  return (
    <div className="flex flex-col gap-3 pt-2 text-sm text-ax-ink-2" data-testid={`fb-fix-${page.id}`}>
      <ol className="list-decimal space-y-1 pl-5">
        <li>Bấm «Nối lại», đăng nhập Facebook bằng tài khoản quản trị Fanpage.</li>
        <li>Chọn Fanpage «{page.name}» và giữ đủ các quyền được tick sẵn.</li>
      </ol>
      <span>Người khác giữ quyền quản trị Fanpage? Gửi họ tin này:</span>
      {guide.isLoading && <span className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" aria-hidden />Đang soạn tin…</span>}
      {guide.isError && <span className="text-ax-danger">Chưa soạn được tin. Bạn đóng «Cách sửa» rồi mở lại.</span>}
      {guide.data && (
        <>
          <div className="whitespace-pre-line rounded-ax-field bg-ax-sunken px-4 py-3 leading-relaxed text-ax-ink" data-testid="fb-admin-guide-text">{guide.data.text}</div>
          <Button variant="ax-secondary" size="ax-sm" className="self-start" onClick={() => void copy()}>
            {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
            {copied ? "Đã chép" : "Sao chép tin"}
          </Button>
        </>
      )}
    </div>
  )
}

interface RowProps {
  page: FacebookPageView
  now: number
  commentAutomation: boolean
  connect: () => void
  connecting: boolean
  connectDisabled: boolean
  onRemove: (p: FacebookPageView) => void
  guideOpen: boolean
  onGuideToggle: (open: boolean) => void
}

function FanpageRow({ page, now, commentAutomation, connect, connecting, connectDisabled, onRemove, guideOpen, onGuideToggle }: RowProps) {
  const st = fanpageStatus(page, now)
  const tone = FANPAGE_STATUS_TONE[st]
  const reconnect = st === "lost" || st === "expiring" || st === "removed"
  const grants = st === "removed" ? [] : fanpageGrants(page, commentAutomation)
  return (
    <li className="border-t border-ax-divider first:border-t-0" data-testid={`fb-row-${page.id}`}>
      <div className="flex flex-wrap items-center gap-3 px-5 py-4 max-md:px-4">
        <FacebookMark />
        <div className="min-w-0 flex-[1_1_240px]">
          <b className="block text-[15px] font-semibold text-ax-ink">{page.name}</b>
          <small className="block text-[13px] text-ax-ink-2">{fanpageNote(page, now)}</small>
        </div>
        <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium max-md:ml-11", TONE_TEXT[tone])} data-testid={`fb-status-${page.id}`}>
          <span aria-hidden className={cn("size-2 rounded-full", TONE_DOT[tone])} />
          {FANPAGE_STATUS_LABEL[st]}
        </span>
        <div className="flex flex-wrap gap-2 max-md:ml-11">
          {reconnect ? (
            <Button variant={st === "lost" ? "ax-primary" : "ax-secondary"} size="ax-sm" onClick={connect} disabled={connectDisabled}>
              {connecting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}Nối lại
            </Button>
          ) : (
            <Button variant="ax-ghost" size="ax-sm" onClick={() => onRemove(page)}>Gỡ Fanpage</Button>
          )}
          {st !== "removed" && (
            <Link href={pageSettingsHref(page.id)} aria-label={`Cài đặt nhận khách của ${page.name}`} className="inline-flex h-9 items-center gap-1.5 rounded-ax-field px-3 text-sm font-medium text-ax-primary-ink hover:bg-ax-hover">
              <Settings2 className="size-4" aria-hidden />Cài đặt nhận khách
            </Link>
          )}
        </div>
      </div>
      {grants.length > 0 && (
        <ul aria-label={`Quyền đã cấp cho ${page.name}`} className="ml-[68px] flex flex-wrap gap-2 pr-5 pb-4 max-md:mx-4">
          {grants.map((g) => (
            <li key={g.label} className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium", GRANT_CLASS[g.state])}>
              {g.state === "co" ? <Check className="size-3.5" aria-hidden /> : g.state === "mat" ? <X className="size-3.5" aria-hidden /> : <Minus className="size-3.5" aria-hidden />}
              {g.label}
              {g.state === "chua" ? " — chưa bật" : g.state === "mat" ? " — mất quyền" : ""}
            </li>
          ))}
        </ul>
      )}
      {st === "lost" && (
        <details className="ml-[68px] pr-5 pb-4 max-md:mx-4" open={guideOpen} onToggle={(e) => onGuideToggle((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="inline-flex min-h-8 cursor-pointer items-center font-medium text-ax-primary-ink max-md:min-h-11">Cách sửa</summary>
          {guideOpen && <FixGuide page={page} />}
        </details>
      )}
    </li>
  )
}

/**
 * Gỡ Page có Hoàn tác: máy chủ xoá token khi gỡ nên không hoàn tác được sau đó ⇒ HOÃN lệnh gỡ tới khi toast Hoàn tác hết hạn.
 * Rời màn, chuyển sang Facebook hay đóng tab khi lệnh gỡ còn chờ ⇒ gỡ luôn (người dùng đã bấm gỡ, không hoàn tác) và đóng toast.
 */
function useDeferredRemove() {
  const qc = useQueryClient()
  const pending = useRef(new Map<number, { timer: ReturnType<typeof setTimeout>; toastId: string | number; name: string }>())
  const [hidden, setHidden] = useState<Set<number>>(() => new Set())
  const unhide = (id: number) => setHidden((h) => { const n = new Set(h); n.delete(id); return n })
  const send = (id: number, name: string, quiet: boolean) =>
    apiClient
      .delete(`/facebook/pages/${id}`)
      .then(() => qc.invalidateQueries({ queryKey: FB_KEYS.pages }))
      .catch((e) => { if (!quiet) toast.error(apiErrorMessage(e, `Không gỡ được ${name}`)) })
  /** Gửi ngay mọi lệnh gỡ còn chờ (không đợi hết thời gian hoàn tác). */
  const flushNow = () => {
    for (const [id, x] of pending.current) {
      clearTimeout(x.timer)
      toast.dismiss(x.toastId)
      void send(id, x.name, true)
    }
    pending.current.clear()
  }
  const flushRef = useRef(flushNow)
  useEffect(() => {
    flushRef.current = flushNow
  })
  useEffect(() => {
    const onHide = () => flushRef.current()
    window.addEventListener("pagehide", onHide)
    return () => {
      window.removeEventListener("pagehide", onHide)
      onHide()
    }
  }, [])
  const remove = (p: FacebookPageView) => {
    setHidden((h) => new Set(h).add(p.id))
    const timer = setTimeout(() => {
      pending.current.delete(p.id)
      void send(p.id, p.name, false).finally(() => unhide(p.id))
    }, UNDO_TOAST_DURATION + 300)
    const toastId = showUndoToast(`Đã gỡ «${p.name}» khỏi Trinity — hội thoại cũ vẫn giữ`, {
      onUndo: () => {
        const x = pending.current.get(p.id)
        if (!x) return
        clearTimeout(x.timer)
        pending.current.delete(p.id)
        unhide(p.id)
      },
    })
    pending.current.set(p.id, { timer, toastId, name: p.name })
  }
  return { hidden, remove, flush: flushNow }
}

/**
 * Kết nối Facebook (thiết kế «Chỉ Facebook»): tài khoản Facebook + «Chọn thêm Fanpage», danh sách Fanpage đang nối với trạng thái
 * (Đang nối / Mất quyền / Sắp hết hạn…), quyền đã cấp, «Nối lại», «Cách sửa» (tin nhờ quản trị Page), «Gỡ Fanpage» có Hoàn tác.
 * Cài đặt nhận khách từng Page (công tắc, người nhận, nguồn) mở ở `?muc=facebook&page=<id>`. Mục khác ở «Cài đặt nâng cao».
 */
export function FacebookPages({ advancedVisible }: { advancedVisible: boolean }) {
  const isAdmin = useAuthStore((s) => s.isAdmin)
  const status = useFacebookStatus(true)
  const pages = useFacebookPages(true)
  const m = useFacebookPageMutations()
  const legacy = useFacebookReturn()
  const { hidden, remove, flush } = useDeferredRemove()
  const [guideFor, setGuideFor] = useState<number | null>(null)
  // Mốc «bây giờ» = lúc tải danh sách (danh sách tự làm mới), không gọi Date.now() trong render.
  const now = pages.dataUpdatedAt

  // Sang Facebook là rời trang hẳn ⇒ gửi trước lệnh gỡ còn chờ.
  const connect = () => m.connect.mutate(undefined, { onSuccess: (url) => { flush(); goToFacebookDialog(url) }, onError: (e) => toast.error(apiErrorMessage(e, "Không mở được hộp thoại Facebook")) })
  const connectDisabled = !status.data?.configured || !status.data.secret_key_configured || m.connect.isPending
  const all = sortFanpages((pages.data ?? []).filter((p) => !hidden.has(p.id)), now)
  const live = all.filter((p) => !p.disconnected)
  const lost = live.filter((p) => fanpageStatus(p, now) === "lost")
  const commentAutomation = status.data?.comment_automation === true

  // Agent Kết nối: «Làm ngay» là thao tác thật của màn (kiểm lại, mở «Cách sửa», chọn thêm Fanpage). `def` giữ nguyên
  // giữa các lần tải lại danh sách (đổi `def` sẽ đóng ngăn agent) ⇒ hành động đọc trạng thái mới nhất qua ref.
  const latest = useRef({ live, lost, connect, check: m.check })
  useEffect(() => {
    latest.current = { live, lost, connect, check: m.check }
  })
  const agent = useMemo<ScreenAgentDef>(
    () => ({
      name: "Kết nối",
      role: "Nối Fanpage Facebook và xử lý mất quyền",
      actions: [
        {
          label: "Kiểm tra lại kết nối các Fanpage",
          hint: "Hỏi lại Facebook trạng thái từng Fanpage đang nối",
          onClick: () => {
            const { live: list, check } = latest.current
            if (list.length === 0) return void toast.message("Chưa có Fanpage nào đang nối")
            // Mỗi Page một lệnh kiểm; gom kết quả thành MỘT thông báo (callback từng lần mutate chỉ chạy cho lần cuối).
            void Promise.allSettled(list.map((p) => check.mutateAsync(p.id))).then((rs) => {
              const failed = list.filter((_, i) => rs[i].status === "rejected").map((p) => p.name)
              const bad = rs.flatMap((r, i) => (r.status === "fulfilled" && (r.value.token_status === "invalid" || r.value.token_status === "expired") ? [list[i].name] : []))
              if (failed.length === 0 && bad.length === 0) toast.success(`Đã kiểm ${list.length} Fanpage: kết nối ổn`)
              if (bad.length > 0) toast.error(`Cần nối lại: ${bad.join(", ")}`)
              if (failed.length > 0) toast.error(`Không kiểm tra được: ${failed.join(", ")}`)
            })
          },
        },
        {
          label: "Soạn hướng dẫn nhờ quản trị Fanpage nối lại",
          hint: "Mở «Cách sửa» của Fanpage mất quyền, có tin soạn sẵn để chép",
          onClick: () => {
            const first = latest.current.lost[0]
            if (!first) return void toast.message("Không có Fanpage nào mất quyền")
            setGuideFor(first.id)
            document.querySelector(`[data-testid="fb-row-${first.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" })
          },
        },
        { label: "Chọn thêm Fanpage", hint: "Mở Facebook để chọn Fanpage cần nối", onClick: () => latest.current.connect() },
      ],
      asks: [
        "Vì sao Fanpage của tôi bị ngắt khỏi Trinity và cần làm gì để nối lại?",
        "Soạn tin nhờ quản trị Fanpage nối lại Fanpage đang mất quyền",
        "Kiểm tra lại quyền của các Fanpage đang nối",
      ],
      can: ["Chẩn đoán vì sao Fanpage mất quyền", "Soạn hướng dẫn và tin nhờ quản trị Fanpage", "Kiểm lại quyền sau khi nối"],
      limits: ["Không đăng nhập hay bấm «Cho phép» thay bạn", "Không gỡ Fanpage", "Không đổi tài khoản Facebook"],
    }),
    [],
  )
  useScreenAgent(agent)

  if (legacy) return null
  return (
    <div className="mx-auto max-w-[1000px] space-y-5" data-testid="fb-pages">
      <header>
        <h1 className="ax-text-title">Kết nối Facebook</h1>
        <p className="mt-1 text-sm text-ax-ink-2">Trinity làm việc trên Fanpage Facebook: tin nhắn Messenger, bình luận, đăng bài.</p>
      </header>

      {status.isError && <ErrorState compact title="Không đọc được cấu hình Facebook" error={status.error} onRetry={() => void status.refetch()} retrying={status.isFetching} />}
      {status.data && <SetupHelp s={status.data} admin={isAdmin} />}

      <section aria-labelledby="fb-acc-t" className="ax-card">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4 max-md:px-4">
          <FacebookMark className="size-10 text-[21px]" />
          <div className="min-w-[200px] flex-1">
            <h2 id="fb-acc-t" className="ax-text-subhead">Tài khoản Facebook</h2>
            <span className="text-[13px] text-ax-ink-2" data-testid="fb-acc-summary">
              {pages.isSuccess ? (live.length === 0 ? "Chưa nối Fanpage nào" : `Đang nối ${live.length} Fanpage` + (lost.length > 0 ? ` · ${lost.length} cần nối lại` : "")) : "Đang tải…"}
            </span>
          </div>
          {!(pages.isSuccess && all.length === 0) && (
            <Button variant="ax-primary" size="ax" onClick={connect} disabled={connectDisabled}>
              {m.connect.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}Chọn thêm Fanpage
            </Button>
          )}
        </div>
        <p className="border-t border-ax-divider px-5 py-3 text-[13px] text-ax-ink-2 max-md:px-4">
          Facebook mở ra để bạn chọn các Fanpage cần nối và cấp quyền; muốn dùng tài khoản Facebook khác thì đăng xuất Facebook trước.
        </p>
      </section>

      {pages.isLoading && <div className="flex items-center gap-2 text-sm text-ax-ink-2"><Loader2 className="size-4 animate-spin" aria-hidden />Đang tải danh sách Fanpage…</div>}
      {pages.isError && <ErrorState compact title="Không tải được danh sách Fanpage" error={pages.error} onRetry={() => void pages.refetch()} retrying={pages.isFetching} />}
      {pages.isSuccess && all.length === 0 && (
        <EmptyState variant="ax" icon={SlidersHorizontal} title="Chưa nối Fanpage nào" message="Đăng nhập Facebook rồi chọn Fanpage trong hộp thoại Facebook. Tin nhắn và bình luận của Fanpage sẽ về Hộp thư."
          action={<Button variant="ax-primary" size="ax" onClick={connect} disabled={connectDisabled}><Plus className="size-4" aria-hidden />Nối Facebook và chọn Fanpage</Button>} />
      )}
      {all.length > 0 && (
        <section aria-labelledby="fb-list-t" className="ax-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-ax-divider px-5 py-3.5 max-md:px-4">
            <h2 id="fb-list-t" className="ax-text-subhead">Fanpage đang nối</h2>
            <span className="text-[13px] text-ax-ink-2">{live.length} Fanpage</span>
          </div>
          <ul>
            {all.map((p) => (
              <FanpageRow
                key={p.id}
                page={p}
                now={now}
                commentAutomation={commentAutomation}
                connect={connect}
                connecting={m.connect.isPending}
                connectDisabled={connectDisabled}
                onRemove={remove}
                guideOpen={guideFor === p.id}
                onGuideToggle={(o) => setGuideFor((g) => (o ? p.id : g === p.id ? null : g))}
              />
            ))}
          </ul>
        </section>
      )}
      {all.length > 0 && <p className="text-[13px] text-ax-ink-2">Gỡ Fanpage chỉ ngừng nhận tin mới; khách hàng, hội thoại và báo cáo cũ vẫn giữ.</p>}

      {advancedVisible && (
        <Link href={ADVANCED_HREF} className="ax-card flex items-center gap-3 px-5 py-4 hover:bg-ax-hover max-md:px-4" data-testid="fb-advanced-link">
          <SlidersHorizontal className="size-5 shrink-0 text-ax-ink-2" aria-hidden />
          <span className="min-w-0 flex-1">
            <b className="block text-[15px] font-semibold text-ax-ink">Cài đặt nâng cao</b>
            <small className="block text-[13px] text-ax-ink-2">Trợ lý AI, webhook, trang bán hàng, nhật ký kết nối</small>
          </span>
        </Link>
      )}
    </div>
  )
}
