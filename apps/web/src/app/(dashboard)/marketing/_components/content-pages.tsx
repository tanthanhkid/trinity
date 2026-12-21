"use client"

import { useEffect, useMemo, useState } from "react"
import { ChevronDown, Plus } from "lucide-react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { LoadingBlock } from "@/components/ui/loading-block"
import { isPostEditable, useSocialAccounts, useSocialDrafts, useSocialSnippets, type SocialPost } from "@/hooks/use-social"
import { useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { useScreenAgent, type ScreenAgentDef } from "@/components/fb/screen-agent"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { ErrorState } from "@/components/ui/error-state"
import { NeedChannel } from "./need-channel"
import { SocialImportDialog } from "./social/social-import"
import { SocialPageSchedule, TEMPLATES_HREF } from "./social/social-page-schedule"
import { SocialPostEdit } from "./social/social-post-edit"
import { SocialQueueDialog } from "./social/social-queue"
import { SocialQuickCompose } from "./social/social-quick-compose"
import { accountsForPage, type AccountScope } from "./social/social-schedule"
import { cn } from "@/lib/utils"
import { useActiveTabInView } from "@/hooks/use-active-tab-in-view"
import { MK } from "./marketing-nav"
import { SocialChannels } from "./social/social-channels"
import { SocialComposer } from "./social/social-composer"
import { SocialDraftsList } from "./social/social-drafts-list"
import { SocialLibrary } from "./social/social-library"
import { SocialPostsList } from "./social/social-posts-list"
import { SocialRecurrenceList } from "./social/social-recurrence"
import { SocialSnippetsDialog } from "./social/social-snippets"
import { SocialStats } from "./social/social-stats"
import { trimEndChars } from "@/lib/text-scan"

const num = (v: string | null) => Number(v) || undefined

/** Hàng viên «Lịch · Bài đã đăng · Kênh đăng bài» của mục Lịch & bài đăng (mỗi viên một URL). */
function ContentTabs() {
  const path = trimEndChars(usePathname() ?? "", "/")
  const tabs = [[MK.calendar, "Lịch"], [MK.posts, "Bài đã đăng"], [MK.channels, "Kênh đăng bài"]] as const
  const ref = useActiveTabInView<HTMLElement>()
  return (
    <nav ref={ref} aria-label="Lịch và bài đăng" className="inline-flex max-w-full gap-1 overflow-x-auto rounded-[10px] bg-ax-sunken p-1 shadow-ax-inset">
      {tabs.map(([href, label]) => (
        <Link key={href} href={href} aria-current={path === href ? "page" : undefined}
          className={cn("inline-flex h-9 shrink-0 items-center rounded-md px-3.5 text-sm font-medium text-ax-ink-2 max-sm:h-11",
            path === href && "bg-ax-surface font-semibold text-ax-ink shadow-[0_1px_2px_rgba(23,24,28,.08),0_0_0_1px_rgba(23,24,28,.04)]")}>
          {label}
        </Link>
      ))}
    </nav>
  )
}

const postHref = (id: number) => `${MK.posts}?post=${id}`
const composeHref = (at: string) => `${MK.compose}?at=${encodeURIComponent(at)}`

/** Từ 1024px «Tự viết một bài» mở ngăn phải; nhỏ hơn thì sang màn soạn toàn màn (`/soan`). */
function useWide() {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 1024px)")
    const on = () => setWide(mql.matches)
    on()
    mql.addEventListener("change", on)
    return () => mql.removeEventListener("change", on)
  }, [])
  return wide
}

/** Kênh đăng bài của Fanpage đang chọn (thanh bên). `scope` null = không biết Fanpage (không có quyền xem Fanpage) ⇒ không lọc. */
export function usePageScope() {
  const fanpage = useCurrentFanpage()
  const accountsQ = useSocialAccounts()
  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data])
  const current = fanpage.enabled ? fanpage.current : null
  const mine = useMemo(() => (current ? accountsForPage(accounts, current.page_id) : []), [accounts, current])
  const scope = useMemo<AccountScope>(() => (current ? new Set(mine.map((a) => a.id)) : null), [current, mine])
  const account = mine.find((a) => a.status === "active") ?? mine[0] ?? null
  return {
    fanpage: current,
    account,
    scope,
    accountsQ,
    active: accounts.filter((a) => a.status === "active"),
    loading: fanpage.isLoading || accountsQ.isLoading,
  }
}

/** Nút chính «Tạo bài» ⇒ menu hai lựa chọn: Từ thư viện mẫu (khuyên dùng) / Tự viết một bài. */
function CreateMenu({ onWrite }: { onWrite: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="ax-primary" size="ax" />}>
        <Plus className="size-4" aria-hidden />Tạo bài<ChevronDown className="size-4" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem className="min-h-11 flex-col items-start gap-0" render={<Link href={TEMPLATES_HREF} />}>
          <span className="font-semibold">Từ thư viện mẫu <span className="font-normal text-ax-ink-3">· Khuyên dùng</span></span>
          <span className="text-xs text-ax-ink-2">Lịch đăng dựng sẵn, bài là nháp chờ duyệt</span>
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 flex-col items-start gap-0" onClick={onWrite}>
          <span className="font-semibold">Tự viết một bài</span>
          <span className="text-xs text-ax-ink-2">Soạn và hẹn giờ một bài</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Ngăn agent tự đóng cùng lúc bấm ⇒ mở hộp thoại ở nhịp sau. */
const later = (f: () => void) => () => void setTimeout(f, 0)

const AGENT_ASKS = [
  "Viết 3 bài cho Fanpage tuần tới về sản phẩm bán chạy, giọng gần gũi, lưu thành bài nháp để tôi duyệt",
  "Lên lịch 3 bài mỗi tuần vào khung giờ đăng của Fanpage tới hết tháng, để ở dạng nháp",
  "Đọc các bài sắp đăng tuần này và gợi ý sửa câu mở bài cho hấp dẫn hơn",
] as const

/**
 * Marketing › Lịch đăng bài › Lịch (thiết kế 12/2026): danh sách theo ngày của Fanpage đang chọn (Danh sách | Lịch tháng),
 * một nút chính «Tạo bài» (menu Thư viện mẫu / Tự viết ⇒ ngăn phải). Khung giờ đăng, bài lặp lại, nhập CSV, thống kê
 * dời vào «Agent Lịch đăng» (mở đúng hộp/màn đang có).
 */
export function CalendarPage() {
  const router = useRouter()
  const wide = useWide()
  const { features } = useOrgFeatures()
  const { can } = usePermissions()
  const canPost = can("social.post") && features.social_posting !== false
  const { fanpage, account, scope, accountsQ, active, loading } = usePageScope()
  const [composeOpen, setComposeOpen] = useState(false)
  const [composeAt, setComposeAt] = useState<string | undefined>(undefined)
  const [editing, setEditing] = useState<SocialPost | null>(null)
  const [queueOpen, setQueueOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [recurOpen, setRecurOpen] = useState(false)

  const write = (at?: string) => {
    if (!wide) return router.push(at ? composeHref(at) : MK.compose)
    setComposeAt(at)
    setComposeOpen(true)
  }
  const open = (p: SocialPost) => (isPostEditable(p) ? setEditing(p) : router.push(postHref(p.id)))

  const agent = useMemo<ScreenAgentDef>(() => ({
    name: "Lịch đăng",
    role: "Lên lịch bài cho Fanpage đang chọn",
    actions: [
      { label: "Đặt khung giờ đăng trong tuần", hint: "Bài «vào hàng đợi» tự lấy khung trống gần nhất", onClick: later(() => setQueueOpen(true)) },
      { label: "Bài đăng định kỳ", hint: "Xem, tạm dừng bài tự đăng hằng ngày/tuần/tháng", onClick: later(() => setRecurOpen(true)) },
      { label: "Nhập nhiều bài từ tệp CSV", hint: "Kiểm từng dòng trước khi tạo", onClick: later(() => setImportOpen(true)) },
      { label: "Xem thống kê bài đăng", hint: "Lượt xem, cảm xúc, bình luận từng bài", href: MK.stats },
      { label: "Tất cả bài đã đăng", hint: "Đăng lại bài lỗi, huỷ, gỡ bài", href: MK.posts },
    ],
    asks: AGENT_ASKS,
    can: ["Tạo bài nháp, hẹn giờ, bài định kỳ", "Gắn bình luận đầu tiên và mã theo dõi link", "Đặt khung giờ đăng hằng tuần"],
    limits: ["Không đăng bài khi bạn chưa xác nhận", "Không gỡ bài đã đăng — bạn gỡ tay", "Chỉ đăng lên Fanpage Facebook"],
  }), [])
  useScreenAgent(agent)

  const dialogs = (
    <>
      <SocialQueueDialog open={queueOpen} onOpenChange={setQueueOpen} />
      <SocialImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <Dialog open={recurOpen} onOpenChange={setRecurOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Bài đăng định kỳ</DialogTitle>
            <DialogDescription>Bài tự đăng đều đặn hằng ngày, tuần hoặc tháng. Tạo mới ở màn soạn đầy đủ, mục «Lặp lại».</DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto pr-1"><SocialRecurrenceList /></div>
        </DialogContent>
      </Dialog>
      {editing && <SocialPostEdit post={editing} onClose={() => setEditing(null)} />}
    </>
  )

  if (loading) return <LoadingBlock count={4} label="Đang tải lịch đăng…" />
  if (accountsQ.isError && !accountsQ.data)
    return (
      <>
        <ErrorState title="Không tải được kênh đăng bài" error={accountsQ.error} onRetry={() => void accountsQ.refetch()} retrying={accountsQ.isFetching} />
        {dialogs}
      </>
    )
  // Fanpage đang chọn chưa có kênh đăng bài ⇒ nói đúng Page nào cần nối quyền đăng bài.
  if (fanpage && !account)
    return (
      <div className="space-y-4">
        <NeedChannel channel={`quyền đăng bài cho Fanpage ${fanpage.name}`} href="/connections?muc=facebook" what="lên lịch bài" />
        {dialogs}
      </div>
    )
  if (!fanpage && active.length === 0 && !accountsQ.isFetching)
    return (
      <>
        <NeedChannel channel="Fanpage để đăng bài" href="/connections?muc=facebook" what="lên lịch bài" />
        {dialogs}
      </>
    )

  return (
    <>
      {account && account.status !== "active" && (
        <p role="status" className="rounded-ax-field border border-ax-line bg-ax-surface px-4 py-3 text-sm text-ax-warn">
          Fanpage {account.name} cần nối lại để đăng bài. Bài đã hẹn sẽ chờ tới khi nối lại.
        </p>
      )}
      <SocialPageSchedule scope={scope} canPost={canPost} onOpen={open} onCreate={write} toolbar={canPost ? <CreateMenu onWrite={() => write()} /> : undefined} />
      {canPost && (
        <SocialQuickCompose
          open={composeOpen}
          onOpenChange={setComposeOpen}
          account={account}
          accounts={active}
          at={composeAt}
          onOpenFull={(id) => router.push(`${MK.compose}?draft=${id}`)}
        />
      )}
      {dialogs}
    </>
  )
}

/** Bài đã đăng; `?post=` tô sáng một bài. */
export function PostsPage() {
  const params = useSearchParams()
  const router = useRouter()
  const highlight = num(params.get("post"))
  useEffect(() => {
    if (highlight) setTimeout(() => document.getElementById(`social-post-${highlight}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 300)
  }, [highlight])
  return (
    <div className="space-y-4">
      <ContentTabs />
      <SocialPostsList highlight={highlight} onCompose={() => router.push(MK.compose)} />
    </div>
  )
}

/** Đường dẫn (không dấu / cuối) của mục lịch sử ngay trước, nếu cùng nguồn và trình duyệt có Navigation API. */
function previousAppPath(): string | null {
  try {
    const nav = (window as unknown as { navigation?: { currentEntry?: { index: number } | null; entries?: () => { url: string | null }[] } }).navigation
    const i = nav?.currentEntry?.index ?? -1
    const prev = i > 0 ? nav?.entries?.()[i - 1]?.url : null
    if (!prev) return null
    const u = new URL(prev)
    return u.origin === window.location.origin ? trimEndChars(u.pathname, "/") : null
  } catch {
    return null
  }
}

/**
 * Rời màn soạn, không bao giờ `push` (Back sau đó không mở lại ô soạn). Mục trước là màn được phép quay về (`backTo`)
 * ⇒ `back()` — về đúng chỗ vừa bấm «Tạo bài», không đẻ thêm mục lịch sử. Còn lại (đăng nhập, OAuth, mở thẳng link,
 * trình duyệt chưa có Navigation API) ⇒ `replace(fallback)`.
 */
function leaveCompose(router: ReturnType<typeof useRouter>, fallback: string, backTo: (path: string) => boolean) {
  const prev = previousAppPath()
  if (prev && prev !== MK.compose && backTo(prev)) return router.back()
  router.replace(fallback)
}

/** Màn Lịch đăng bài / Marketing đã mở màn soạn (Lịch, Bài đã đăng, Nháp, trang chủ Marketing…). */
const isMarketingScreen = (p: string) => p === "/marketing" || p.startsWith("/marketing/")

/** Soạn bài; `?draft=` mở một nháp, `?at=` điền sẵn giờ hẹn (từ lịch). */
export function ComposePage() {
  const params = useSearchParams()
  const router = useRouter()
  const draftId = num(params.get("draft"))
  const at = params.get("at")
  const drafts = useSocialDrafts()
  const draft = draftId ? drafts.data?.find((d) => d.id === draftId) : undefined
  // Bài mới: luôn đăng lên Fanpage đang chọn (không có ô chọn Page). Mở nháp thì giữ nguyên các Page của nháp.
  const { account, loading } = usePageScope()
  if ((draftId && drafts.isLoading) || loading) return <LoadingBlock count={3} label="Đang mở bản nháp…" />
  return (
    <SocialComposer
      lockAccountId={!draftId && account?.status === "active" ? account.id : undefined}
      key={draft?.id ?? `new-${at ?? ""}`}
      draft={draft}
      preset={at ? { at, n: 1 } : undefined}
      fullscreen
      // Rời màn soạn không bao giờ `push`: Back của trình duyệt sau đó không mở lại ô soạn (kẹt vòng).
      onCreated={(kind) => router.replace(kind === "recurring" ? MK.calendar : MK.posts)}
      onGoCalendar={() => leaveCompose(router, MK.calendar, (p) => p === MK.calendar)}
      onClose={() => leaveCompose(router, MK.calendar, isMarketingScreen)}
    />
  )
}

/** Bản nháp; `?draft=` tô sáng một nháp. Mở nháp ⇒ màn soạn với nháp đó. */
export function DraftsPage() {
  const params = useSearchParams()
  const router = useRouter()
  return <SocialDraftsList highlight={num(params.get("draft"))} onOpen={(d) => router.push(`${MK.compose}?draft=${d.id}`)} onCompose={() => router.push(MK.compose)} />
}

/** Thư viện ảnh/video (`?media=` tô sáng) + mẫu câu (bộ hashtag, chữ ký). */
export function LibraryPage() {
  const params = useSearchParams()
  const snippets = useSocialSnippets()
  const [open, setOpen] = useState(false)
  const list = snippets.data ?? []
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="ax-text-subhead text-ax-ink">Mẫu câu</h2>
              <p className="text-sm text-ax-ink-2">Bộ hashtag và chữ ký chèn nhanh khi soạn bài.</p>
            </div>
            <Button variant="ax-secondary" size="ax" onClick={() => setOpen(true)}>Quản lý mẫu câu</Button>
          </div>
          {snippets.isSuccess && list.length === 0 && <p className="text-sm text-ax-ink-2">Chưa có mẫu câu nào.</p>}
          {list.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {list.map((s) => (
                <li key={s.id} className="rounded-full border border-ax-line bg-ax-surface px-3 py-1 text-sm text-ax-ink">
                  {s.name}<span className="ml-1.5 text-xs text-ax-ink-3">{s.kind === "signature" ? (s.is_default ? "chữ ký mặc định" : "chữ ký") : "hashtag"}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <SocialSnippetsDialog open={open} onOpenChange={setOpen} />
      <SocialLibrary highlight={num(params.get("media"))} />
    </div>
  )
}

/** Kênh đăng bài đã liên kết. Kết quả OAuth `?social=` do `OAuthResultBanner` (layout) báo, kể cả khi wizard chiếm màn hình. */
export function ChannelsPage() {
  return (
    <div className="space-y-4">
      <ContentTabs />
      <p className="text-sm text-ax-ink-2">Kênh đã liên kết để đăng bài. Liên kết thêm hoặc gỡ kênh là việc của Quản trị viên.</p>
      <SocialChannels />
    </div>
  )
}

/** Marketing › Hiệu quả › Thống kê bài đăng. */
export function StatsPage() {
  const router = useRouter()
  return <SocialStats onOpen={(id) => router.push(postHref(id))} />
}
