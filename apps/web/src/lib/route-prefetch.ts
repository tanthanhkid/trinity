import type { QueryClient } from '@tanstack/react-query'
import { fetchKanbanBoards, KANBAN_BOARDS_STALE_MS } from '@/hooks/kanban/use-kanban-boards'
import { EMPTY_FILTER, INTERACTION_STATS_KEY, fetchInteractionStats, fetchInteractions, interactionListKey } from './inbox-queries'

/**
 * Nạp trước DỮ LIỆU của màn kế khi rê chuột / focus vào mục menu (cùng lúc `router.prefetch` nạp trước mã), để lúc bấm
 * dữ liệu đã về hoặc đang về. Chỉ làm cho màn có khoá + hàm nạp dùng chung với chính màn đó (không nhân đôi logic).
 * Lỗi nuốt: nạp trước chỉ là tối ưu. `staleTime` ngắn để không giữ dữ liệu cũ quá lâu.
 */
const WARM_STALE_MS = 15_000

const warmed = new Map<string, number>()

export function prefetchRouteData(qc: QueryClient, href: string): void {
  const path = href.split(/[?#]/)[0]?.replace(/\/$/, '') ?? ''
  const last = warmed.get(path) ?? 0
  if (Date.now() - last < WARM_STALE_MS) return
  switch (path) {
    case '/inbox':
      warmed.set(path, Date.now())
      void qc.prefetchQuery({ queryKey: INTERACTION_STATS_KEY, queryFn: fetchInteractionStats, staleTime: WARM_STALE_MS })
      void qc.prefetchQuery({ queryKey: interactionListKey(EMPTY_FILTER), queryFn: () => fetchInteractions(EMPTY_FILTER), staleTime: WARM_STALE_MS })
      return
    case '/kanban':
      // Một lượt `GET /kanban/overview` (boards + board đầu + thẻ từng cột + roster), ghi cache như trang tự nạp: lúc bấm
      // vào Kanban với cache trống không còn đợt boards → cards nối tiếp.
      warmed.set(path, Date.now())
      void qc.prefetchQuery({
        queryKey: ['kanban-boards'],
        queryFn: () => fetchKanbanBoards(qc, true),
        staleTime: KANBAN_BOARDS_STALE_MS,
      })
      return
    default:
      return
  }
}
