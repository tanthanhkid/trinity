'use client'

import { useEffect, useRef, useState } from 'react'
import type { Bell } from 'lucide-react'
import { Loader2 } from 'lucide-react'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import {
  useNotificationsInfinite,
  flattenNotificationPages,
  type NotificationItem,
} from '@/hooks/use-notifications-list'
import { LEVEL_UI, notificationStyle, formatRelativeTime } from '@/lib/notification-display'
import { AnimatePresence, motion } from 'motion/react'
import { motionTokens } from '@/lib/motion-tokens'
import { LoadingBlock } from '@/components/ui/loading-block'

// ---------------------------------------------------------------------------
// cửa sổ Thông báo tách 2 tab "Chưa đọc" / "Đã đọc" +
// infinite scroll (bỏ giới hạn 20). Dùng chung cho cả 2 icon (Bell +
// MessageSquare) qua prop `categoryFilter`.
// ---------------------------------------------------------------------------

const SCROLL_THRESHOLD_PX = 80

interface NotificationPanelProps {
  open: boolean
  categoryFilter: (n: NotificationItem) => boolean
  emptyIcon: typeof Bell
  emptyLabelUnread: string
  emptyLabelRead: string
  onClickItem: (n: NotificationItem) => void
}

function NotificationRow({
  n,
  onClick,
}: {
  n: NotificationItem
  onClick: () => void
}) {
  const config = notificationStyle(n.event_type)
  const Icon = config.icon
  const lv = LEVEL_UI[config.level]

  return (
    <button
      type="button"
      data-level={config.level}
      className={`relative flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 ${
        !n.is_read ? 'bg-muted/30' : ''
      }`}
      onClick={onClick}
    >
      {/* vạch màu mức quan trọng (chỉ tin chưa đọc, để mắt quét nhanh) */}
      {!n.is_read && <span aria-hidden className={`absolute top-3 bottom-3 left-0 w-[3px] rounded-r-full ${lv.bar}`} />}
      <div className={`relative mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl ${config.iconClass}`}>
        <Icon className="size-[18px]" />
        {config.level === 'critical' && !n.is_read && (
          <span aria-hidden className="absolute -top-1 -right-1 size-3 rounded-full border-2 border-popover bg-red-500 motion-safe:animate-pulse" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-muted-foreground">{config.topic}</span>
          {config.level !== 'info' && (
            <span className={`rounded-full px-1.5 py-px text-xs font-semibold ring-1 ring-inset ${lv.badge}`}>{lv.label}</span>
          )}
          <span className="ml-auto text-xs text-muted-foreground/70">{formatRelativeTime(n.created_at)}</span>
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`text-sm truncate ${!n.is_read ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
            title={n.title}
          >
            {n.title}
          </span>
          <AnimatePresence initial={false}>
            {!n.is_read && (
              <motion.span
                key="dot"
                className={`size-2 shrink-0 rounded-full ${config.dotClass}`}
                exit={{ opacity: 0, scale: 0.4, transition: { duration: motionTokens.duration.exit } }}
              />
            )}
          </AnimatePresence>
        </div>
        <p className={`mt-0.5 text-xs leading-relaxed line-clamp-2 ${!n.is_read ? 'text-foreground/70' : 'text-muted-foreground'}`}>
          {n.body}
        </p>
      </div>
    </button>
  )
}

function TabPane({
  items,
  emptyLabel,
  emptyIcon: EmptyIcon,
  hasNextPage,
  isFetchingNextPage,
  isLoading,
  onLoadMore,
  onClickItem,
}: {
  items: NotificationItem[]
  emptyLabel: string
  emptyIcon: typeof Bell
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isLoading: boolean
  onLoadMore: () => void
  onClickItem: (n: NotificationItem) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)

  function handleScroll() {
    const el = containerRef.current
    if (!el || isFetchingNextPage || !hasNextPage) return
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    if (distanceToBottom <= SCROLL_THRESHOLD_PX) onLoadMore()
  }

  // 2 icon (Bell/MessageSquare) dùng CHUNG queryKey + lọc client-side theo
  // event_type — nếu trang hiện tại không có item khớp category nhưng vẫn
  // còn trang phía sau, tự tải tiếp (KHÔNG dừng ở "rỗng" oan, và người dùng
  // không có cách nào cuộn để tải thêm khi danh sách đang hiển thị rỗng).
  useEffect(() => {
    if (!isLoading && items.length === 0 && hasNextPage && !isFetchingNextPage) {
      onLoadMore()
    }
  }, [isLoading, items.length, hasNextPage, isFetchingNextPage, onLoadMore])

  if (isLoading || (items.length === 0 && hasNextPage)) {
    return (
      <LoadingBlock variant="lines" count={3} avatar label="Đang tải thông báo…" className="px-4 py-4" />
    )
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
        <EmptyIcon className="empty-enter-icon size-8 opacity-30" />
        <span className="empty-enter-copy text-sm">{emptyLabel}</span>
      </div>
    )
  }

  return (
    <div ref={containerRef} onScroll={handleScroll} className="max-h-[400px] overflow-y-auto">
      {/* Lần đầu mở: các dòng hiện lần lượt (tối đa ~8 dòng đầu); tải thêm thì hiện ngay. */}
      {items.map((n, i) => (
        <motion.div
          key={n.id}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: motionTokens.duration.standard, ease: motionTokens.ease.enter, delay: Math.min(i, 8) * 0.025 }}
        >
          <NotificationRow n={n} onClick={() => onClickItem(n)} />
        </motion.div>
      ))}
      {isFetchingNextPage && (
        <div className="flex justify-center py-3 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
        </div>
      )}
    </div>
  )
}

export function NotificationPanel({
  open,
  categoryFilter,
  emptyIcon,
  emptyLabelUnread,
  emptyLabelRead,
  onClickItem,
}: NotificationPanelProps) {
  const [tab, setTab] = useState<'unread' | 'read'>('unread')

  // Mở dropdown → luôn quay về tab "Chưa đọc" (mặc định theo yêu cầu).
  useEffect(() => {
    if (open) setTab('unread')
  }, [open])

  const unreadQuery = useNotificationsInfinite(false, open && tab === 'unread')
  const readQuery = useNotificationsInfinite(true, open && tab === 'read')

  const unreadItems = flattenNotificationPages(unreadQuery.data?.pages).filter(categoryFilter)
  const readItems = flattenNotificationPages(readQuery.data?.pages).filter(categoryFilter)

  function handleClickItem(n: NotificationItem) {
    onClickItem(n)
    if (!n.is_read) setTab('read')
  }

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as 'unread' | 'read')}>
      <TabsList variant="line" className="mx-4 mt-1">
        <TabsTrigger value="unread">Chưa đọc</TabsTrigger>
        <TabsTrigger value="read">Đã đọc</TabsTrigger>
      </TabsList>
      <TabsContent value="unread">
        <TabPane
          items={unreadItems}
          emptyLabel={emptyLabelUnread}
          emptyIcon={emptyIcon}
          hasNextPage={!!unreadQuery.hasNextPage}
          isFetchingNextPage={unreadQuery.isFetchingNextPage}
          isLoading={unreadQuery.isLoading}
          onLoadMore={() => void unreadQuery.fetchNextPage()}
          onClickItem={handleClickItem}
        />
      </TabsContent>
      <TabsContent value="read">
        <TabPane
          items={readItems}
          emptyLabel={emptyLabelRead}
          emptyIcon={emptyIcon}
          hasNextPage={!!readQuery.hasNextPage}
          isFetchingNextPage={readQuery.isFetchingNextPage}
          isLoading={readQuery.isLoading}
          onLoadMore={() => void readQuery.fetchNextPage()}
          onClickItem={handleClickItem}
        />
      </TabsContent>
    </Tabs>
  )
}
