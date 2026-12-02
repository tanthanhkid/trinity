"use client"

import { useState, type ReactNode } from "react"
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Image as ImageIcon, Loader2, Play, Plus } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { StatusPill, type ConnectionTone } from "@/components/ui/connection-row"
import { ErrorState } from "@/components/ui/error-state"
import { LoadingBlock } from "@/components/ui/loading-block"
import { Segmented } from "@/components/fb/segmented"
import { addDays, addMonths, dayOf, monthGrid, monthTitle, rangeFilter, timeOf, WEEKDAY_LABELS } from "@/lib/custom-objects/calendar"
import { todayVn } from "@/lib/format"
import { cn } from "@/lib/utils"
import { CALENDAR_MAX_POSTS, RANGE_MAX_PAGES, useSocialPostsRangeAll, type SocialPost } from "@/hooks/use-social"
import { defaultSlot } from "./social-calendar"
import {
  countByDay, failedBefore, firstLine, groupUpcoming, longDay, postWhen, postsInScope, postsOnDay, rowStatus, shortDay,
  ROW_STATUS_LABEL, type AccountScope, type RowStatus,
} from "./social-schedule"

/** Thư viện mẫu, chỉ mẫu Lịch đăng (trang của Tự động › Thư viện mẫu). */
export const TEMPLATES_HREF = "/marketing/tu-dong/mau?loai=ld"

const TONE: Record<RowStatus, ConnectionTone> = {
  scheduled: "info", publishing: "info", published: "connected", partial: "warning", failed: "danger", cancelled: "off",
}

function Thumb({ p }: { p: SocialPost }) {
  const m = p.media[0]
  const Icon = !m ? FileText : m.type === "video" ? Play : ImageIcon
  return (
    <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-ax-primary-soft text-ax-primary-ink">
      <Icon className="size-5" strokeWidth={1.75} />
    </span>
  )
}

/** Một bài một dòng: giờ · ảnh nhỏ · dòng đầu · trạng thái (theo Fanpage đang chọn). */
function Row({ p, scope, withDay, onOpen }: { p: SocialPost; scope: AccountScope; withDay?: boolean; onOpen: (p: SocialPost) => void }) {
  const when = postWhen(p)
  const day = dayOf(when, "datetime") ?? ""
  const s = rowStatus(p, scope)
  const text = firstLine(p.content) || (p.media.length ? "(chỉ có ảnh/video)" : "(không có chữ)")
  return (
    <li>
      <button type="button" onClick={() => onOpen(p)} data-testid="social-schedule-row"
        className="flex min-h-16 w-full cursor-pointer items-center gap-3 px-4 py-2 text-left outline-none hover:bg-ax-hover focus-visible:shadow-[var(--ax-focus-ring)] max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-3">
        <span className="w-32 shrink-0 text-sm whitespace-nowrap text-ax-ink-2 tabular-nums max-sm:order-1 max-sm:w-auto">
          {withDay ? `${shortDay(day)} · ` : ""}{timeOf(when, "datetime")}
        </span>
        <span className="max-sm:order-0"><Thumb p={p} /></span>
        <span className="min-w-0 flex-1 truncate font-medium text-ax-ink max-sm:order-3 max-sm:basis-full max-sm:pl-14">{text}</span>
        <StatusPill tone={TONE[s]} className="max-sm:order-2 max-sm:ml-auto">{ROW_STATUS_LABEL[s]}</StatusPill>
      </button>
    </li>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold text-ax-ink-2">{title}</h2>
      <ul className="divide-y divide-ax-line overflow-hidden rounded-ax-card border border-ax-line bg-ax-surface">{children}</ul>
    </section>
  )
}

/** Trạng thái trống (thiết kế: lời mời + thư viện mẫu / tự viết). */
export function ScheduleEmpty({ onWrite, canPost, onMonth }: { onWrite: () => void; canPost: boolean; /** Sang lịch tháng (có thể còn bài xa hơn tuần này). */ onMonth?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-ax-card border border-dashed border-ax-line bg-ax-surface px-6 py-10 text-center" data-testid="social-schedule-empty">
      <CalendarDays className="size-8 text-ax-primary" strokeWidth={1.5} aria-hidden />
      <div>
        <h2 className="ax-text-subhead text-ax-ink">Tuần này chưa có bài nào lên lịch</h2>
        <p className="mt-1 max-w-md text-sm text-ax-ink-2">Chọn một mẫu lịch đăng có sẵn để Fanpage đều bài mỗi tuần, hoặc tự viết một bài. Bài chỉ lên Fanpage khi bạn bấm đăng hoặc lên lịch.</p>
      </div>
      {canPost && (
        <div className="flex flex-wrap justify-center gap-2">
          <Link href={TEMPLATES_HREF} className={buttonVariants({ variant: "ax-primary", size: "ax" })}>Xem thư viện mẫu</Link>
          <Button type="button" variant="ax-secondary" size="ax" onClick={onWrite}>Tự viết một bài</Button>
        </div>
      )}
      {onMonth && <Button type="button" variant="ax-ghost" size="ax" onClick={onMonth}>Xem lịch tháng</Button>}
    </div>
  )
}

type View = "ds" | "lich"
const VIEWS = [{ value: "ds", label: "Danh sách" }, { value: "lich", label: "Lịch" }] as const

/**
 * Lịch đăng bài của Fanpage đang chọn: mặc định danh sách theo ngày (Hôm nay · Ngày mai · Tuần này), «Lịch» = lịch tháng
 * chỉ chấm + số bài, bấm ngày mới xem bài của ngày đó.
 */
export function SocialPageSchedule({
  scope,
  canPost,
  onOpen,
  onCreate,
  toolbar,
}: {
  scope: AccountScope
  canPost: boolean
  onOpen: (p: SocialPost) => void
  /** Tạo bài; `at` = giờ hẹn điền sẵn (bấm từ một ngày trên lịch). */
  onCreate: (at?: string) => void
  /** Nút thêm ở bên phải thanh công cụ (vd «Tạo bài»). */
  toolbar?: ReactNode
}) {
  const today = todayVn()
  const [view, setView] = useState<View>("ds")
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Kiểu xem" value={view} options={VIEWS} onChange={setView} />
        <span className="flex-1" />
        {toolbar}
      </div>
      {view === "ds" ? <DayList today={today} scope={scope} canPost={canPost} onOpen={onOpen} onCreate={onCreate} onMonth={() => setView("lich")} /> : <MonthView today={today} scope={scope} canPost={canPost} onOpen={onOpen} onCreate={onCreate} />}
    </div>
  )
}

function CapNote({ more }: { more: boolean }) {
  return more ? <p className="text-[13px] text-ax-warn">Khoảng này có hơn {CALENDAR_MAX_POSTS * RANGE_MAX_PAGES} bài — chỉ hiện {CALENDAR_MAX_POSTS * RANGE_MAX_PAGES} bài mới nhất.</p> : null
}

function DayList({ today, scope, canPost, onOpen, onCreate, onMonth }: { today: string; scope: AccountScope; canPost: boolean; onOpen: (p: SocialPost) => void; onCreate: (at?: string) => void; onMonth: () => void }) {
  // 7 ngày trước (bài lỗi cần thử lại) tới hết «Tuần này».
  const range = rangeFilter("datetime", { from: addDays(today, -7), to: addDays(today, 6) })
  const q = useSocialPostsRangeAll(range.from, range.to)
  if (q.isLoading) return <LoadingBlock count={4} label="Đang tải lịch đăng…" />
  if (q.isError && !q.data) return <ErrorState compact title="Không tải được lịch đăng" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
  const posts = postsInScope(q.data?.data ?? [], scope)
  const groups = groupUpcoming(posts, today, scope).filter((g) => g.posts.length > 0)
  const failed = failedBefore(posts, today, scope)
  const todayN = groups.find((g) => g.key === "today")?.posts.length ?? 0
  const weekN = groups.reduce((n, g) => n + g.posts.length, 0)
  if (groups.length === 0 && failed.length === 0) return <ScheduleEmpty canPost={canPost} onWrite={() => onCreate()} onMonth={onMonth} />
  return (
    <div className="space-y-6">
      <p className="text-sm text-ax-ink-2" aria-live="polite">
        Hôm nay {todayN} · tuần này {weekN} bài{q.isFetching && <Loader2 className="ml-2 inline size-3.5 animate-spin" aria-label="Đang cập nhật" />}
      </p>
      <CapNote more={Boolean(q.data?.next_cursor)} />
      {failed.length > 0 && (
        <Group title="Cần xem lại · không đăng được">
          {failed.map((p) => <Row key={p.id} p={p} scope={scope} withDay onOpen={onOpen} />)}
        </Group>
      )}
      {groups.map((g) => (
        <Group key={g.key} title={g.title}>
          {g.posts.map((p) => <Row key={p.id} p={p} scope={scope} withDay={g.key === "week"} onOpen={onOpen} />)}
        </Group>
      ))}
    </div>
  )
}

function MonthView({ today, scope, canPost, onOpen, onCreate }: { today: string; scope: AccountScope; canPost: boolean; onOpen: (p: SocialPost) => void; onCreate: (at?: string) => void }) {
  const [anchor, setAnchor] = useState(today)
  const [picked, setPicked] = useState(today)
  /** Đổi tháng ⇒ chọn hôm nay nếu thuộc tháng mới, không thì ngày 1. */
  const goMonth = (n: number) => {
    const a = addMonths(anchor, n)
    setAnchor(a)
    setPicked(a.slice(0, 7) === today.slice(0, 7) ? today : `${a.slice(0, 7)}-01`)
  }
  const grid = monthGrid(anchor)
  const days = grid.flat()
  const range = rangeFilter("datetime", { from: days[0], to: days[days.length - 1] })
  const q = useSocialPostsRangeAll(range.from, range.to)
  const posts = postsInScope(q.data?.data ?? [], scope)
  const counts = countByDay(posts, scope)
  const dayPosts = postsOnDay(posts, picked, scope)
  const month = anchor.slice(0, 7)
  return (
    <section aria-labelledby="ld-thang" className="space-y-4">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ax-ghost" size="ax-icon" aria-label="Tháng trước" onClick={() => goMonth(-1)}><ChevronLeft className="size-4" /></Button>
        <h2 id="ld-thang" className="ax-text-subhead flex-1 text-ax-ink">{monthTitle(anchor)}{q.isFetching && <Loader2 className="ml-2 inline size-4 animate-spin" aria-label="Đang tải" />}</h2>
        {month !== today.slice(0, 7) && <Button type="button" variant="ax-ghost" size="ax" onClick={() => { setAnchor(today); setPicked(today) }}>Hôm nay</Button>}
        <Button type="button" variant="ax-ghost" size="ax-icon" aria-label="Tháng sau" onClick={() => goMonth(1)}><ChevronRight className="size-4" /></Button>
      </div>
      {q.isError && <ErrorState compact title="Không tải được lịch đăng" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      <CapNote more={Boolean(q.data?.next_cursor)} />
      <div className="grid grid-cols-7 gap-1" data-testid="social-month-grid">
        {WEEKDAY_LABELS.map((w) => <span key={w} className="py-1 text-center text-xs font-semibold text-ax-ink-3">{w}</span>)}
        {days.map((d) => {
          if (d.slice(0, 7) !== month) return <span key={d} aria-hidden />
          const c = counts.get(d)
          return (
            <button key={d} type="button" onClick={() => setPicked(d)} aria-pressed={d === picked} aria-label={`${longDay(d)}, ${c?.n ?? 0} bài`}
              className={cn("flex min-h-[72px] cursor-pointer flex-col items-start gap-1 rounded-lg border border-ax-line bg-ax-surface p-2 text-left outline-none hover:border-ax-field-border focus-visible:shadow-[var(--ax-focus-ring)] max-sm:min-h-[52px] max-sm:items-center max-sm:p-1",
                d === picked && "border-ax-primary shadow-[0_0_0_2px_var(--ax-primary-soft)]")}>
              <span className={cn("text-sm font-medium tabular-nums text-ax-ink", d === today && "font-semibold text-ax-primary-ink")}>{Number(d.slice(8))}</span>
              {c && (
                <span className="inline-flex items-center gap-1.5 text-xs text-ax-ink-2">
                  <span className={cn("size-2 rounded-full max-sm:size-1.5", c.failed ? "bg-[var(--ax-danger-ink)]" : "bg-ax-primary")} aria-hidden />
                  <span className="max-sm:sr-only">{c.n} bài</span>
                </span>
              )}
            </button>
          )
        })}
      </div>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex-1 text-sm font-semibold text-ax-ink-2">{longDay(picked)} · {dayPosts.length} bài</h3>
          {canPost && picked >= today && (
            <Button type="button" variant="ax-ghost" size="ax" onClick={() => onCreate(defaultSlot(picked))}><Plus className="size-4" aria-hidden />Tạo bài ngày này</Button>
          )}
        </div>
        {dayPosts.length > 0 ? (
          <ul className="divide-y divide-ax-line overflow-hidden rounded-ax-card border border-ax-line bg-ax-surface">
            {dayPosts.map((p) => <Row key={p.id} p={p} scope={scope} onOpen={onOpen} />)}
          </ul>
        ) : (
          <p className="text-sm text-ax-ink-2">Ngày này chưa có bài.</p>
        )}
      </div>
    </section>
  )
}
