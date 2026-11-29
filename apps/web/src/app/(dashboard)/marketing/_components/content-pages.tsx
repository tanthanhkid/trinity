"use client"

import { useEffect, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { toast } from "sonner"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { LoadingBlock } from "@/components/ui/loading-block"
import { useSocialDrafts, useSocialSnippets } from "@/hooks/use-social"
import { cn } from "@/lib/utils"
import { MK } from "./marketing-nav"
import { SocialCalendar } from "./social/social-calendar"
import { SocialChannels } from "./social/social-channels"
import { SocialComposer } from "./social/social-composer"
import { SocialDraftsList } from "./social/social-drafts-list"
import { SocialLibrary } from "./social/social-library"
import { SocialPostsList } from "./social/social-posts-list"
import { SocialRecurrenceList } from "./social/social-recurrence"
import { SocialSnippetsDialog } from "./social/social-snippets"
import { SocialStats } from "./social/social-stats"

const num = (v: string | null) => Number(v) || undefined

/** Hàng viên «Lịch · Bài đã đăng · Kênh đăng bài» của mục Lịch & bài đăng (mỗi viên một URL). */
function ContentTabs() {
  const path = (usePathname() ?? "").replace(/\/+$/, "")
  const tabs = [[MK.calendar, "Lịch"], [MK.posts, "Bài đã đăng"], [MK.channels, "Kênh đăng bài"]] as const
  return (
    <nav aria-label="Lịch và bài đăng" className="inline-flex max-w-full gap-1 overflow-x-auto rounded-[10px] bg-ax-sunken p-1 shadow-ax-inset">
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
const composeAt = (at: string) => `${MK.compose}?at=${encodeURIComponent(at)}`

/** Marketing › Nội dung › Lịch: lịch tháng/tuần + bài lặp lại. */
export function CalendarPage() {
  const router = useRouter()
  return (
    <div className="space-y-4">
      <ContentTabs />
      <SocialCalendar onOpen={(id) => router.push(postHref(id))} onSchedule={(at) => router.push(composeAt(at))} />
      <SocialRecurrenceList />
    </div>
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

/** Soạn bài; `?draft=` mở một nháp, `?at=` điền sẵn giờ hẹn (từ lịch). */
export function ComposePage() {
  const params = useSearchParams()
  const router = useRouter()
  const draftId = num(params.get("draft"))
  const at = params.get("at")
  const drafts = useSocialDrafts()
  const draft = draftId ? drafts.data?.find((d) => d.id === draftId) : undefined
  if (draftId && drafts.isLoading) return <LoadingBlock count={3} label="Đang mở bản nháp…" />
  return (
    <SocialComposer
      key={draft?.id ?? `new-${at ?? ""}`}
      draft={draft}
      preset={at ? { at, n: 1 } : undefined}
      onCreated={(kind) => router.push(kind === "recurring" ? MK.calendar : MK.posts)}
      onGoCalendar={() => router.push(MK.calendar)}
      onClose={() => router.push(MK.posts)}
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

/** Kênh đăng bài đã liên kết; nhận kết quả OAuth `?social=` (máy chủ chuyển về `/social?tab=channels`, trang đó chuyển sang đây). */
export function ChannelsPage() {
  const params = useSearchParams()
  const router = useRouter()
  useEffect(() => {
    const r = params.get("social")
    if (!r) return
    if (r === "connected") toast.success(`Đã liên kết ${params.get("count") ?? ""} kênh.`)
    else if (r === "cancelled") toast.info("Đã huỷ liên kết.")
    else toast.error(params.get("reason") || "Liên kết không thành công. Thử lại, hoặc kiểm cấu hình ứng dụng của mạng.")
    router.replace(MK.channels)
  }, [params, router])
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
