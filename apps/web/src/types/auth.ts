import type { Grants, OrgRole } from '@trinity/rbac'

/**
 * Vai trò theo tổ chức (owner/admin/member): `/auth/me` (và response login/refresh) trả `role`, `org`, `orgs`,
 * `isAdmin`, `isOwner`; KHÔNG còn `permissions`/`roles`. FE tự suy quyền giao diện từ vai trò
 * (`grantsForRole` của `@trinity/rbac`, lưu ở `useAuthStore`); mọi gate dùng `usePermissions()` (`@/lib/rbac`).
 */
export interface User {
  id: number
  email: string
  full_name: string
  avatar_url: string | null
  /** Không còn trong `/auth/me` (cây quản lý đã bỏ). */
  manager_id?: number | null
  /** `/auth/me` hiện không trả — form Hồ sơ cá nhân (đổi thông tin tài khoản) vẫn gửi `phone` qua PATCH profile. */
  phone?: string | null
}

/** @deprecated Vai trò hiển thị của người dùng; suy từ `org.role_name`, không còn trả `roles[]` từ máy chủ. */
export interface Role {
  id: number
  name: string
  is_system: boolean
}

export interface AuthTokens {
  accessToken: string
  refreshToken: string
}

/**
 * Hình dạng chung của `/auth/me` VÀ response login/refresh (spec §5.2,
 * `services/auth/src/auth/auth.service.ts` `toMeResponse()`).
 */
export interface AuthMe {
  user: User
  /** Vai trò của người dùng trong tổ chức đang chọn. */
  role?: OrgRole
  isAdmin?: boolean
  isOwner?: boolean
  org?: OrgSummary
  orgs?: OrgSummary[]
  /** @deprecated Máy chủ cũ; bản mới không trả. */
  roles?: Role[]
  /** @deprecated Máy chủ cũ; bản mới không trả — quyền suy từ `role`. */
  permissions?: Grants
  /** Company of the user (`/auth/me`). */
  company?: Company
  /** Đăng nhập đúng nhưng không còn công ty hoạt động nào: phiên «chưa có công ty» (không có `org`, không gọi được API công ty). */
  noOrg?: boolean
  /** Tên công ty đang khoá tài khoản (chỉ khi `noOrg`): để nói đúng "bị quản trị công ty X tạm khoá". */
  lockedOrg?: string | null
}

export interface OrgSummary {
  id: number
  name: string
  role: OrgRole
  role_name: string
  last_used_at?: string | null
}

export interface Company {
  id: number
  name: string
  multi_tenant: boolean
}
