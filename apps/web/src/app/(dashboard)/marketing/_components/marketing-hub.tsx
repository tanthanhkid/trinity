"use client"

import type { ReactNode } from "react"
import { useRouter } from "next/navigation"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { buttonVariants } from "@/components/ui/button-variants"
import { ErrorState } from "@/components/ui/error-state"
import { HeroCard, HeroCardLabel, HeroCardTile } from "@/components/ui/hero-card"
import { Skeleton } from "@/components/ui/skeleton"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { useSocialPostsRange } from "@/hooks/use-social"
import { addDays, rangeFilter, timeOf, vnDay, dayOf } from "@/lib/custom-objects/calendar"
import { todayVn } from "@/lib/format"
import { useOrgRole } from "@/lib/rbac"
import { cn } from "@/lib/utils"
import {
  useBroadcasts, useChatLinks, useCommentRules, useMessageFlows, type Broadcast,
} from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { MK } from "./marketing-nav"
import { SocialCalendar } from "./social/social-calendar"
import { channelsLine, useMarketingChannels, useMarketingSummary, type MarketingSummary } from "./use-marketing"

type Tone = "warn" | "ok" | "info"
const DOT: Record<Tone, string> = { warn: "bg-ax-warn", ok: "bg-ax-success", info: "bg-ax-primary" }
const PILL: Record<Tone, string> = {
  warn: "bg-ax-warn-soft text-ax-warn",
  ok: "bg-ax-success-soft text-ax-success",
  info: "bg-ax-primary-soft text-ax-primary-ink",
}

function Box({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="rounded-ax-card bg-ax-surface p-4 shadow-ax-card" data-testid={testId}>
      <h2 className="mb-2 text-[15px] font-semibold text-ax-ink">{title}</h2>
      <div className="divide-y divide-ax-divider">{children}</div>
    </section>
  )
}

function Row({ href, children, pill, tone, dot }: { href?: string; children: ReactNode; pill?: ReactNode; tone?: Tone; dot?: Tone }) {
  const inner = (
    <>
      {dot && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", DOT[dot])} />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {pill !== undefined && <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums", PILL[tone ?? "info"])}>{pill}</span>}
    </>
  )
  const cls = "flex min-h-11 items-center gap-2.5 py-1.5 text-sm text-ax-ink"
  return href ? <Link href={href} className={cn(cls, "hover:text-ax-primary-ink")}>{inner}</Link> : <div className={cls}>{inner}</div>
}

const Empty = ({ children }: { children: ReactNode }) => <p className="py-2 text-sm text-ax-ink-2">{children}</p>

/** Việc cần làm suy từ số liệu thật; không có gì ⇒ một dòng «không có việc gì». */
export function todoItems(s: MarketingSummary | undefined, ch: { zaloNeedsReauth: boolean; reauth: string[] }): Array<{ text: string; href: string; tone: Tone }> {
  const out: Array<{ text: string; href: string; tone: Tone }> = []
  if (!s) return out
  if (s.posts_failed > 0) out.push({ text: `${s.posts_failed} bài đăng lỗi tuần này`, href: MK.posts, tone: "warn" })
  for (const name of ch.reauth) out.push({ text: `Kênh ${name} cần liên kết lại để đăng bài`, href: MK.channels, tone: "warn" })
  if (ch.zaloNeedsReauth) out.push({ text: "Zalo OA cần kết nối lại", href: "/connections?muc=zalo-oa", tone: "warn" })
  if (s.pages_without_rules > 0) out.push({ text: `${s.pages_without_rules} Page chưa có quy tắc trả lời bình luận`, href: MK.comments, tone: "warn" })
  if (s.automations.comment_rules_test > 0) out.push({ text: `${s.automations.comment_rules_test} quy tắc bình luận đang chạy thử`, href: MK.comments, tone: "info" })
  if (s.drafts > 0) out.push({ text: `${s.drafts} bản nháp chờ đăng`, href: MK.drafts, tone: "ok" })
  return out
}

/** Lượt gửi đang chạy/đã hẹn, và lượt xong trong kỳ (để thấy kết quả). */
export function runningCampaigns(list: Broadcast[] | undefined, since: string | undefined): Broadcast[] {
  return (list ?? []).filter((b) => b.status === "sending" || b.status === "scheduled" || (b.status === "done" && !!since && !!b.finished_at && b.finished_at >= since)).slice(0, 4)
}

function progress(b: Broadcast): string {
  if (b.status === "scheduled") return b.scheduled_at ? `${vnDay(dayOf(b.scheduled_at, "datetime") ?? "")} ${timeOf(b.scheduled_at, "datetime")}` : "Đã hẹn"
  if (b.status === "done") return "Xong"
  return b.total > 0 ? `${Math.round(((b.sent + b.failed + b.skipped) / b.total) * 100)}%` : "Đang gửi"
}

function Kpi({ value, label, loading }: { value: number | undefined; label: string; loading: boolean }) {
  return (
    <HeroCardTile className="min-w-[120px] flex-1">
      {loading ? <Skeleton className="h-7 w-10 bg-white/20" /> : <b className="block text-2xl leading-tight font-bold tabular-nums">{value ?? 0}</b>}
      <span className="text-[13px] text-[var(--ax-on-hero-ink-2)]">{label}</span>
    </HeroCardTile>
  )
}

/** Trang chủ trung tâm Marketing (`/marketing`): khối nhấn tuần này, việc cần làm, chiến dịch, tự động, lịch đăng tháng. */
export function MarketingHub() {
  const router = useRouter()
  const { isAdmin } = useOrgRole()
  const { features } = useOrgFeatures()
  const s = useMarketingSummary("week")
  const ch = useMarketingChannels()
  const fbOn = ch.fbOn
  const broadcasts = useBroadcasts(fbOn)
  const rules = useCommentRules(fbOn)
  const flows = useMessageFlows(fbOn)
  const links = useChatLinks(fbOn)
  const today = todayVn()
  const upcoming = rangeFilter("datetime", { from: today, to: addDays(today, 13) })
  const posts = useSocialPostsRange(upcoming.from, upcoming.to)
  const line = channelsLine(ch)
  const channelsLoading = ch.pagesLoading || ch.zaloLoading || ch.postingLoading
  const reauth = ch.posting.filter((a) => a.status === "reauth").map((a) => a.name)
  const todo = todoItems(s.data, { zaloNeedsReauth: ch.zaloNeedsReauth, reauth })
  const camps = runningCampaigns(broadcasts.data, s.data?.from)
  const autos: Array<{ key: string; text: string; pill: string; tone: Tone; href: string }> = [
    ...(rules.data ?? []).filter((r) => r.is_active).map((r) => ({ key: `r${r.id}`, text: `Bình luận: ${r.name}`, pill: r.mode === "live" ? "Bật" : "Chạy thử", tone: (r.mode === "live" ? "ok" : "info") as Tone, href: MK.comments })),
    ...(flows.data ?? []).filter((f) => f.is_active).map((f) => ({ key: `f${f.id}`, text: `Kịch bản: ${f.name}`, pill: "Bật", tone: "ok" as Tone, href: `${MK.flows}?kich-ban=${f.id}` })),
    ...(links.data ?? []).filter((l) => l.is_active).map((l) => ({ key: `l${l.id}`, text: `Link/QR: ${l.name}`, pill: `${l.clicks} lượt`, tone: "info" as Tone, href: `${MK.links}?link=${l.id}` })),
  ]
  const next = (posts.data?.data ?? []).filter((p) => p.status === "scheduled").sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? "")).slice(0, 5)

  return (
    <div className="space-y-4">
      <HeroCard className="flex flex-wrap items-center justify-between gap-4" data-testid="marketing-hero">
        <div className="min-w-0 space-y-1">
          <HeroCardLabel>Tuần này</HeroCardLabel>
          <p className="text-lg font-semibold text-white">
            {channelsLoading ? "Đang tải kênh…" : line || "Chưa nối kênh nào"}
          </p>
          {!channelsLoading && !line && (
            isAdmin
              ? <Link href="/connections" className={cn(buttonVariants({ variant: "ax-on-hero", size: "ax" }), "mt-2")}>Đến Kết nối</Link>
              : <p className="text-sm text-[var(--ax-on-hero-ink-2)]">Nhờ Quản trị viên nối Fanpage hoặc Zalo OA ở Kết nối.</p>
          )}
        </div>
        <div className="flex w-full flex-wrap gap-2 lg:w-auto">
          {features.social_posting !== false && <Kpi value={s.data?.posts_scheduled} label="bài đã lên lịch" loading={s.isLoading} />}
          <Kpi value={s.data?.new_contacts_from_pages} label="khách mới từ Page" loading={s.isLoading} />
          {fbOn && <Kpi value={s.data?.broadcasts_running} label="đợt gửi đang chạy" loading={s.isLoading} />}
        </div>
      </HeroCard>
      {s.isError && <ErrorState compact title="Không tải được số liệu marketing" error={s.error} onRetry={() => void s.refetch()} retrying={s.isFetching} />}

      {/* minmax(0,1fr): dải chip cuộn ngang trong một thẻ không được nong cột lưới quá bề ngang màn (390px tràn 5px). */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-3">
        <Box title="Việc cần làm" testId="marketing-todo">
          {s.isLoading ? <Skeleton className="h-16 w-full" /> : todo.length === 0 ? <Empty>Không có việc gì cần làm.</Empty> : todo.map((t) => <Row key={t.text} href={t.href} dot={t.tone}>{t.text}</Row>)}
        </Box>
        <Box title="Chiến dịch đang chạy" testId="marketing-campaigns">
          {!fbOn ? <Empty>Gửi Messenger hàng loạt đang tắt.</Empty> : broadcasts.isLoading ? <Skeleton className="h-16 w-full" /> : camps.length === 0 ? (
            <Empty>Chưa có đợt gửi nào đang chạy. <Link href={MK.messenger} className="font-semibold text-ax-primary-ink hover:underline">Soạn tin gửi hàng loạt</Link></Empty>
          ) : camps.map((b) => (
            <Row key={b.id} href={`${MK.messenger}?luot=${b.id}`} pill={progress(b)} tone={b.status === "done" ? "ok" : "info"}>
              {b.name}{b.total > 0 ? ` · ${b.total} người` : ""}
            </Row>
          ))}
        </Box>
        <Box title="Tự động đang bật" testId="marketing-autos">
          {!fbOn ? <Empty>Công cụ tự động trên Fanpage đang tắt.</Empty> : rules.isLoading || flows.isLoading || links.isLoading ? <Skeleton className="h-16 w-full" /> : autos.length === 0 ? (
            <Empty>Chưa bật tự động nào. <Link href={MK.comments} className="font-semibold text-ax-primary-ink hover:underline">Tạo quy tắc trả lời bình luận</Link></Empty>
          ) : autos.slice(0, 5).map((a) => <Row key={a.key} href={a.href} pill={a.pill} tone={a.tone}>{a.text}</Row>)}
        </Box>
      </div>

      {features.social_posting !== false && (
        <>
          <section className="rounded-ax-card bg-ax-surface p-4 shadow-ax-card max-lg:hidden" data-testid="marketing-calendar">
            <h2 className="mb-2 text-[15px] font-semibold text-ax-ink">Lịch đăng</h2>
            <SocialCalendar compact onOpen={(id) => router.push(`${MK.posts}?post=${id}`)} onSchedule={(at) => router.push(`${MK.compose}?at=${encodeURIComponent(at)}`)} />
          </section>
          <div className="lg:hidden">
            <Box title="Sắp đăng" testId="marketing-upcoming">
              {posts.isLoading ? <Skeleton className="h-16 w-full" /> : next.length === 0 ? (
                <Empty>Chưa có bài nào hẹn giờ trong 2 tuần tới.</Empty>
              ) : next.map((p) => (
                <Row key={p.id} href={`${MK.posts}?post=${p.id}`} pill={p.scheduled_at ? `${vnDay(dayOf(p.scheduled_at, "datetime") ?? "")} ${timeOf(p.scheduled_at, "datetime")}` : undefined}>
                  {p.content.trim() || "(chỉ có ảnh/video)"}
                </Row>
              ))}
            </Box>
            <Link href={MK.calendar} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-ax-primary-ink">Xem lịch đăng</Link>
          </div>
        </>
      )}
    </div>
  )
}
