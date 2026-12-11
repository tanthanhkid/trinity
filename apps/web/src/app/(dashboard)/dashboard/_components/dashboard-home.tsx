'use client'

/* Tổng quan «Tương tác Facebook» (thiết kế tong-quan, 12/2026): lời chào + số tin đang chờ + MỘT nút chính «Trả lời» →
 * dải 4 chỉ số → «Cần xử lý» (chỉ khoảnh khắc hỏng có dữ liệu thật) | «Kết nối của Fanpage này» (Page đang chọn ở thanh bên).
 * Mọi số từ endpoint sẵn có; thiếu quyền/chưa có dữ liệu thì «—» hoặc không hiện mục, KHÔNG số mẫu. Màn này không có agent
 * riêng; thiết kế bỏ thẻ trạng thái nối trợ lý AI. Chiến dịch (khối nhấn của thiết kế) chưa có trong mã ⇒ chưa vẽ. */

import { useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Hourglass, Inbox, MessagesSquare, type LucideIcon } from 'lucide-react'
import { HoverLink as Link } from '@/components/app-shell/hover-link'
import { buttonVariants } from '@/components/ui/button-variants'
import { useAuth } from '@/hooks/use-auth'
import { useCurrentFanpage } from '@/hooks/use-current-fanpage'
import { useAiActionsPendingCount } from '@/hooks/ai-actions/use-ai-actions'
import { getUserDisplayName } from '@/lib/user-identity'
import { fetchInteractionStats, INTERACTION_STATS_KEY } from '@/lib/inbox-queries'
import { usePermissions } from '@/lib/rbac'
import { cn } from '@/lib/utils'
import { formatLongDateVn, greetingForHour, vnClockParts } from './dashboard-greeting'
import { useDashboardFilter } from './dashboard-filter-context'
import { useCanSeeOverview, useDashboardOverview } from './use-dashboard-overview'
import { AWAITING_LIMIT, useAwaitingConversations, useRecentPostsForPage } from './use-fb-home'
import { attentionItems, awaitingSummary, countFailedPosts, pageConnectionRows, type ConnTone } from './fb-home-utils'
import { ModuleIcon } from '@/components/ui/module-icon'
import { moduleTone, type ModuleTone } from '@/lib/module-tone'

const nf = (n: number) => n.toLocaleString('vi-VN')
const noopSubscribe = () => () => {}

const DOT: Record<ConnTone, string> = { ok: 'bg-ax-success', warn: 'bg-ax-warn', bad: 'bg-ax-danger', off: 'bg-ax-ink-3' }
const BADGE: Record<'warn' | 'bad', string> = { warn: 'bg-ax-warn-soft text-ax-ink', bad: 'bg-ax-danger-soft text-ax-ink' }

/** Ô chỉ số; `module` = phân hệ nguồn của số (ô icon + màu nhấn cùng tông menu trái — `styles/ax-kpi.css`).
 *  Số 0 / «—» hiện màu nhạt để ô có số thật nổi lên; icon phân hệ lặp lại thành hình chìm ở góc. */
function Kpi({ label, value, note, module, icon, tone: toneProp }: {
  label: string; value: string; note?: string; module: string
  /** Hai ô cùng phân hệ (vd hai ô Hộp thư) phải khác icon + tông để không trùng nhau. */
  icon?: LucideIcon; tone?: ModuleTone
}) {
  const tone = toneProp ?? moduleTone(module)
  return (
    <div className="ax-card ax-kpi" data-tone={tone} data-empty={value === '0' || value === '—' ? '' : undefined}>
      <span className="ax-kpi-top">
        <span className="ax-kpi-label">{label}</span>
        <ModuleIcon module={module} icon={icon} tone={tone} size="lg" />
      </span>
      <span className="ax-amount ax-kpi-num">{value}</span>
      {note && <span className="ax-kpi-note">{note}</span>}
      <ModuleIcon module={module} icon={icon} tone={tone} className="ax-kpi-wm" />
    </div>
  )
}

export function DashboardHome() {
  const { user } = useAuth()
  const name = user ? getUserDisplayName(user, '') : ''
  // Giờ + ngày phụ thuộc đồng hồ máy khách ⇒ chỉ dựng sau mount (SSR và lần hydrate đầu cùng markup).
  const now = useSyncExternalStore(noopSubscribe, () => Math.floor(Date.now() / 60_000) * 60_000, () => null)
  const hour = now === null ? null : vnClockParts(new Date(now)).hour

  const { can } = usePermissions()
  const fp = useCurrentFanpage()
  const page = fp.current
  const awaiting = useAwaitingConversations()
  const recentPosts = useRecentPostsForPage()
  const pendingAi = useAiActionsPendingCount(true)
  const stats = useQuery({ queryKey: INTERACTION_STATS_KEY, queryFn: fetchInteractionStats, staleTime: 60_000, retry: false })
  const canOverview = useCanSeeOverview()
  const { effective } = useDashboardFilter()
  const overview = useDashboardOverview(effective)

  /* ---- Tin chờ trả lời (Page đang chọn; không có bộ chọn Page ⇒ mọi Page) ---- */
  // Máy chủ chưa lọc theo Page: lấy tối đa AWAITING_LIMIT hội thoại chờ của mọi Page rồi lọc ở đây. Chạm trần ⇒ số của Page là
  // cận dưới, ghi «+».
  const rows = awaiting.data ?? []
  const sum = now === null ? { waiting: 0, expiring: 0 } : awaitingSummary(rows, page?.page_id ?? null, now)
  const capped = rows.length >= AWAITING_LIMIT
  const waitingText = awaiting.enabled && awaiting.data !== undefined ? `${nf(sum.waiting)}${capped ? '+' : ''}` : null

  const items = attentionItems({
    page,
    expiring: sum.expiring,
    failedPosts: countFailedPosts(recentPosts.posts, recentPosts.accounts, page?.page_id ?? null),
    pendingAi: pendingAi.data ?? 0,
  })

  // «Cần xử lý» chỉ nói «không có gì» khi mọi nguồn đã đọc xong.
  const attnLoading = (awaiting.enabled && awaiting.isLoading) || recentPosts.loading || pendingAi.isLoading || fp.isLoading
  const attnError = (awaiting.enabled && awaiting.isError) || recentPosts.error || pendingAi.isError
  const s = stats.data
  const ov = canOverview ? overview.data : undefined
  const canInbox = awaiting.enabled

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <ModuleIcon module="dashboard" size="lg" className="max-sm:hidden" />
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.01em] text-ax-ink">
              {hour === null ? 'Xin chào' : greetingForHour(hour)}
              {name ? `, ${name}` : ''}
            </h1>
            <p className="mt-1 text-sm text-ax-ink-2" aria-live="polite">
              {now !== null && formatLongDateVn(new Date(now))}
              {waitingText !== null && (
                <>
                  {' · '}
                  <b className="ax-amount text-ax-ink">{waitingText}</b> tin đang chờ trả lời{page ? ` ở ${page.name}` : ''}.
                </>
              )}
            </p>
          </div>
        </div>
        {canInbox && (
          <Link href="/inbox?kenh=facebook" className={cn(buttonVariants({ variant: 'ax-primary', size: 'ax' }), 'shrink-0 gap-2')}>
            <Inbox className="size-4" aria-hidden />
            {waitingText !== null && sum.waiting > 0 ? `Trả lời ${waitingText} tin chờ` : 'Mở Hộp thư'}
          </Link>
        )}
      </div>

      {/* Ba ô đầu: `/interactions/stats` chưa lọc theo Page ⇒ ghi rõ là số mọi Fanpage. */}
      <section aria-label="Chỉ số hôm nay" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi module="inbox" icon={MessagesSquare} label="Tin nhắn + bình luận" value={s ? nf(s.messages_today + s.comments_today) : '—'} note="hôm nay · mọi Fanpage" />
        <Kpi module="automation" label="Tự động trả lời" value={s ? nf(s.auto_handled_today) : '—'} note="hôm nay · mọi Fanpage" />
        <Kpi module="inbox" icon={Hourglass} tone="amber" label="Chưa trả lời" value={s ? nf(s.unanswered_7d) : '—'} note="7 ngày · mọi Fanpage" />
        {canOverview ? (
          <Kpi module="contacts" label="Khách mới" value={ov ? nf(ov.customers.new_this_month) : '—'} note="tháng này" />
        ) : (
          <Kpi module="inbox" label="Đang chờ trả lời" value={waitingText ?? '—'} note={page ? page.name : undefined} />
        )}
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section aria-labelledby="xl-t" className="ax-card px-5 py-[18px]">
          <h2 id="xl-t" className="mb-2 flex items-center gap-2.5 text-base font-semibold">
            <ModuleIcon module="dashboard" size="sm" />
            Cần xử lý
          </h2>
          {items.length === 0 ? (
            attnLoading ? (
              <p className="py-2 text-sm text-ax-ink-3">Đang kiểm…</p>
            ) : attnError ? (
              <p className="py-2 text-sm text-ax-ink-2">Chưa kiểm được hết — thử tải lại trang.</p>
            ) : (
              <p className="py-2 text-sm text-ax-ink-2">Không có gì cần xử lý lúc này.</p>
            )
          ) : (
            <ul>
              {items.map((it) => (
                <li key={it.key} className="flex flex-wrap items-center gap-3 border-t border-ax-divider py-3 first:border-t-0">
                  <span className={cn('shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold', BADGE[it.tone])}>{it.badge}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ax-ink">{it.title}</p>
                    {it.sub && <p className="text-xs text-ax-ink-3">{it.sub}</p>}
                  </div>
                  <Link href={it.href} className={cn(buttonVariants({ variant: 'ax-secondary', size: 'ax-sm' }), 'max-sm:min-h-11')}>
                    {it.cta}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {fp.enabled && (
          <section aria-labelledby="kn-t" className="ax-card px-5 py-[18px]">
            <div className="mb-2 flex items-center gap-2">
              <h2 id="kn-t" className="flex flex-1 items-center gap-2.5 text-base font-semibold">
                <ModuleIcon module="connections" size="sm" />
                Kết nối của Fanpage này
              </h2>
              {can('integrations.webhooks') && (
                <Link href="/connections?muc=facebook" className={cn(buttonVariants({ variant: 'ax-ghost', size: 'ax-sm' }), 'max-sm:min-h-11')}>
                  Quản lý
                </Link>
              )}
            </div>
            {fp.isLoading ? (
              <p className="py-2 text-sm text-ax-ink-3">Đang tải…</p>
            ) : !page ? (
              <div className="py-2 text-sm text-ax-ink-2">
                <p>Chưa nối Fanpage nào. Nối Fanpage để tin nhắn, bình luận và bài đăng chạy về Trinity.</p>
                <Link href="/connections?muc=facebook" className={cn(buttonVariants({ variant: 'ax-secondary', size: 'ax-sm' }), 'mt-2 max-sm:min-h-11')}>
                  Nối Fanpage
                </Link>
              </div>
            ) : (
              <ul>
                {pageConnectionRows(page).map((r) => (
                  <li key={r.key} className="flex min-h-11 items-center gap-3 border-t border-ax-divider py-2 first:border-t-0">
                    <span className="min-w-0 flex-1 text-sm text-ax-ink">{r.label}</span>
                    <span className="text-xs text-ax-ink-2">{r.note}</span>
                    <span className={cn('size-2.5 shrink-0 rounded-full', DOT[r.tone])} aria-hidden />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
