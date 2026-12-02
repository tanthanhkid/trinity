'use client'

import { useQuery } from '@tanstack/react-query'
import apiClient from '@/lib/api-client'
import { usePermissions } from '@/lib/rbac'
import { useOrgFeatures } from '@/hooks/use-org-features'
import { INBOX_CHANNEL_PERMISSION } from '@/app/(dashboard)/inbox/_components/inbox-access'
import type { AwaitingConversation } from './fb-home-utils'

/** Tối đa máy chủ trả một lần — chạm trần thì hiện «100+». */
export const AWAITING_LIMIT = 100

/** Hội thoại Messenger đang chờ trả lời (tin cuối là của khách) — cùng luật quyền + công tắc với kênh Messenger ở Hộp thư. */
export function useAwaitingConversations() {
  const { can } = usePermissions()
  const { features, isResolved } = useOrgFeatures()
  const enabled = can(INBOX_CHANNEL_PERMISSION.facebook) && isResolved && features.inbox !== false && features.facebook_page !== false
  const q = useQuery<AwaitingConversation[]>({
    queryKey: ['dashboard', 'fb-awaiting'],
    enabled,
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
    retry: false,
    queryFn: async () =>
      (await apiClient.get<{ data: AwaitingConversation[] }>('/facebook/conversations', { params: { unanswered: 1, limit: AWAITING_LIMIT } })).data.data,
  })
  return { ...q, enabled }
}

interface PostTargetLite { account_id: number; network: string; status: string }
interface PostLite { targets: PostTargetLite[] }
interface AccountLite { id: number; external_id?: string | null }

/** Bài gần đây + tài khoản đăng bài (để biết bài lỗi thuộc Fanpage nào). Chỉ người được đăng bài. */
export function useRecentPostsForPage() {
  const { can } = usePermissions()
  const { features, isResolved } = useOrgFeatures()
  const enabled = isResolved && features.social_posting !== false && can('social.post')
  const posts = useQuery<PostLite[]>({
    queryKey: ['dashboard', 'fb-recent-posts'],
    enabled,
    staleTime: 120_000,
    retry: false,
    queryFn: async () => (await apiClient.get<{ data: PostLite[] }>('/social/posts', { params: { limit: 50 } })).data.data,
  })
  const accounts = useQuery<AccountLite[]>({
    queryKey: ['dashboard', 'fb-post-accounts'],
    enabled,
    staleTime: 300_000,
    retry: false,
    queryFn: async () => (await apiClient.get<{ data: AccountLite[] }>('/social/accounts')).data.data,
  })
  return {
    enabled,
    posts: posts.data ?? [],
    accounts: accounts.data ?? [],
    loading: enabled && (posts.isLoading || accounts.isLoading),
    error: enabled && (posts.isError || accounts.isError),
  }
}
