import type { OrgRole } from "@trinity/rbac"
import apiClient, { freezeApiForNavigation, refreshTokens } from "./api-client"
import { landingPath } from "./landing"
import { toLoginResult, type LoginResponseRaw, type LoginResult } from "./auth-api"
import { getRefreshToken, setAccessToken, setRefreshToken } from "./token-storage"
import { wipeLocalCaches } from "./local-cache"
import { queryClient } from "./query-client"
import { useAuthStore } from "@/store/auth"
import type { ServicePlan } from "./service-plan"

/** Một tổ chức của tôi (`GET /orgs`). */
export interface MyOrg {
  id: number
  name: string
  role: OrgRole
  role_name?: string
  last_used_at?: string | null
}

export interface OrgDetail {
  id: number
  name: string
  logo_url: string | null
  plan: string | null
  /** Gói dịch vụ (của chủ sở hữu) kèm hạn mức và mức dùng. */
  service_plan?: ServicePlan
  member_count: number
  owner_user_id: number | null
  role: OrgRole
  role_name: string
}

export interface OrgMember {
  id: number
  full_name: string
  email: string | null
  avatar_url: string | null
  role: OrgRole
  status: "active" | "locked"
  joined_at: string | null
}

export interface OrgMembersPayload {
  members: OrgMember[]
  me: { id: number; role: OrgRole }
  owner_id: number | null
  max_users: number | null
  active_count: number
}

export type InviteStatus = "pending" | "accepted" | "revoked" | "expired" | "unusable"

export interface OrgInvitation {
  id: number
  email: string
  role: OrgRole
  role_name: string
  status: InviteStatus
  invited_by_name?: string | null
  expires_at: string
  created_at: string
}

export interface InviteResult {
  invited: Array<{ id: number; email: string; role: OrgRole; path: string; email_sent?: boolean }>
  errors: Array<{ email: string; error: string }>
}

export interface InvitePreview {
  org: { id: number; name: string }
  inviter_name: string | null
  email_masked: string
  role: OrgRole
  role_name: string
  expires_at: string
  has_account: boolean
}

export const orgKeys = {
  org: ["org"] as const,
  orgs: ["orgs"] as const,
  members: ["org", "members"] as const,
  invitations: ["org", "invitations"] as const,
}

/** Sau đổi vai trò, chuyển quyền chủ, xoá thành viên: vai trò/thành viên/tổ chức/phiên đều phải lấy lại. */
export function invalidateOrgQueries(qc: { invalidateQueries: (f: { queryKey: readonly unknown[] }) => unknown }) {
  void qc.invalidateQueries({ queryKey: orgKeys.org })
  void qc.invalidateQueries({ queryKey: orgKeys.orgs })
  void qc.invalidateQueries({ queryKey: ["auth", "me"] })
}

export async function getOrg(): Promise<OrgDetail> {
  return (await apiClient.get<OrgDetail>("/org")).data
}
export async function updateOrg(body: { name?: string; logo_url?: string | null }): Promise<void> {
  await apiClient.patch("/org", body)
}
export async function deleteOrg(confirm_name: string): Promise<{ orgs: MyOrg[] }> {
  return (await apiClient.delete<{ orgs: MyOrg[] }>("/org", { data: { confirm_name } })).data
}
export async function listMyOrgs(): Promise<MyOrg[]> {
  return (await apiClient.get<{ data: MyOrg[] }>("/orgs")).data.data
}
export async function createOrg(name: string): Promise<LoginResult> {
  return toLoginResult((await apiClient.post<LoginResponseRaw>("/orgs", { name })).data)
}
export async function switchOrg(id: number): Promise<LoginResult> {
  return toLoginResult((await apiClient.post<LoginResponseRaw>(`/orgs/${id}/switch`)).data)
}
export async function leaveOrg(): Promise<{ orgs: MyOrg[] }> {
  return (await apiClient.post<{ orgs: MyOrg[] }>("/org/members/leave")).data
}
export async function listOrgMembers(): Promise<OrgMembersPayload> {
  return (await apiClient.get<OrgMembersPayload>("/org/members")).data
}
export async function updateOrgMember(uid: number, body: { role?: "admin" | "member"; status?: "active" | "locked" }) {
  await apiClient.patch(`/org/members/${uid}`, body)
}
export async function removeOrgMember(uid: number, reassign_to: number) {
  await apiClient.delete(`/org/members/${uid}`, { data: { reassign_to } })
}
export async function transferOwner(user_id: number) {
  await apiClient.post("/org/transfer-owner", { user_id })
}
export async function listInvitations(): Promise<OrgInvitation[]> {
  return (await apiClient.get<{ data: OrgInvitation[] }>("/org/invitations")).data.data
}
export async function inviteMembers(emails: string[], role: "admin" | "member"): Promise<InviteResult> {
  return (await apiClient.post<InviteResult>("/org/invitations", { emails, role })).data
}
export async function revokeInvitation(id: number) {
  await apiClient.delete(`/org/invitations/${id}`)
}
export async function resendInvitation(id: number) {
  await apiClient.post(`/org/invitations/${id}/resend`)
}
export async function getInvitePreview(token: string): Promise<InvitePreview> {
  return (await apiClient.get<InvitePreview>(`/invite/${encodeURIComponent(token)}`)).data
}
/** Nhận lời mời: đang đăng nhập (đúng email) thì không cần `code`; chưa đăng nhập thì gửi mã đã nhận qua email. */
export async function acceptInvite(token: string, body: { code?: string; full_name?: string } = {}): Promise<LoginResult> {
  return toLoginResult((await apiClient.post<LoginResponseRaw>(`/invite/${encodeURIComponent(token)}/accept`, body)).data)
}

/** Tách danh sách email dán vào ô nhập (dấu phẩy, chấm phẩy, xuống dòng, khoảng trắng). */
export function parseEmails(raw: string): string[] {
  const seen = new Set<string>()
  for (const part of raw.split(/[\s,;]+/)) {
    const e = part.trim().toLowerCase()
    if (e) seen.add(e)
  }
  return [...seen]
}

/** Che email như máy chủ (`a***@domain`) để so với email đã che của lời mời. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@")
  if (!local || !domain) return "***"
  return `${[...local][0]}***@${domain}`
}

/**
 * Lưu phiên của tổ chức mới rồi nạp lại thẳng Tổng quan (dữ liệu cache của tổ chức cũ không được sót).
 * Thứ tự quan trọng (lỗi 401 thoáng qua sau khi nhận lời mời/đổi tổ chức): chặn request của trang cũ TRƯỚC, rồi ghi token mới
 * một lần (không `clearTokens()` giữa chừng làm tab khác và request đang bay thấy "không có token"), rồi mới điều hướng.
 */
export function enterOrgSession(res: LoginResult, to?: string) {
  freezeApiForNavigation()
  void queryClient.cancelQueries()
  queryClient.clear()
  setAccessToken(res.tokens.accessToken)
  setRefreshToken(res.tokens.refreshToken)
  wipeLocalCaches({ notify: false })
  useAuthStore.getState().setAuth(res, res.tokens)
  // Phiên «chưa có công ty» luôn vào màn riêng của nó, bất kể `to`.
  if (typeof window !== "undefined") window.location.assign(res.noOrg ? landingPath(res) : (to ?? "/dashboard"))
}

/**
 * Sau khi rời / bị xoá khỏi công ty cuối cùng (hoặc xoá công ty duy nhất): token công ty đã chết, nhưng tài khoản vẫn đăng nhập
 * được. Đổi refresh token lấy phiên «chưa có công ty» và vào màn đó thay vì đăng xuất. Không đổi được ⇒ `false` (caller đăng xuất).
 */
export async function enterNoOrgSession(): Promise<boolean> {
  const token = getRefreshToken()
  if (!token) return false
  try {
    const data = (await refreshTokens(token)) as unknown as LoginResponseRaw
    if (!data?.access_token) return false
    enterOrgSession(toLoginResult(data))
    return true
  } catch {
    return false
  }
}

/**
 * Rời hoặc xoá tổ chức hiện tại rồi vào thẳng tổ chức khác của tôi (không phải đăng nhập lại). Token của tổ chức cũ chết ngay
 * khi `action` xong, nên phiên của tổ chức kế phải xin TRƯỚC (`/orgs/:id/switch` cần token còn sống), cất trong biến, và chỉ
 * dùng sau khi `action` thành công. Không còn tổ chức nào ⇒ trả `null` (caller đưa về trang đăng nhập).
 */
export async function exitOrgKeepingSession(currentOrgId: number | undefined, action: () => Promise<unknown>): Promise<LoginResult | null> {
  let next: LoginResult | null = null
  try {
    const others = (await listMyOrgs()).filter((o) => o.id !== currentOrgId)
    if (others[0]) next = await switchOrg(others[0].id)
  } catch {
    next = null
  }
  await action()
  return next
}
