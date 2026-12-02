import type { QueryClient } from '@tanstack/react-query'
import { EMPTY_FB_INBOX_FILTER, facebookInboxKey, fetchFacebookInbox, type InteractionPage } from './inbox-queries'
import { fanpageStorageKey, pickCurrentFanpage, readStoredFanpage } from '@/hooks/use-current-fanpage'
import type { FacebookPageView } from '@/app/(dashboard)/settings/_components/integrations/use-facebook'
import { useAuthStore } from '@/store/auth'

/**
 * Page đang chọn ở thanh bên, tính từ danh sách Page đã có trong bộ nhớ đệm (thanh bên đã tải) + lựa chọn đã lưu.
 * Chưa có danh sách (vd thành viên không xem được Page) ⇒ null, giống màn Hộp thư.
 */
function currentPageId(qc: QueryClient): string | null {
  const pages = qc.getQueryData<FacebookPageView[]>(['facebook', 'pages']) // = FB_KEYS.pages
  if (!pages) return null
  const { org, user } = useAuthStore.getState()
  return pickCurrentFanpage(pages, readStoredFanpage(fanpageStorageKey(org?.id, user?.id)))?.page_id ?? null
}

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
    {
      warmed.set(path, Date.now())
      // Cùng khoá + hàm nạp với danh sách mặc định của Hộp thư (Page đang chọn, không lọc).
      const f = { ...EMPTY_FB_INBOX_FILTER, pageId: currentPageId(qc) }
      void qc.prefetchInfiniteQuery({
        queryKey: facebookInboxKey(f),
        queryFn: ({ pageParam }) => fetchFacebookInbox(f, pageParam),
        initialPageParam: null as string | null,
        getNextPageParam: (last: InteractionPage) => last.next_before ?? undefined,
        staleTime: WARM_STALE_MS,
      })
      return
    }
    default:
      return
  }
}
