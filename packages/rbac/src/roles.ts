import { ALL_PERMISSIONS, Permission } from './catalog'
import type { Grants } from './grants'

/** Vai trò của thành viên trong tổ chức (`org_members.role`), kiểu Claude Team. */
export type OrgRole = 'owner' | 'admin' | 'member'
export const ORG_ROLES: readonly OrgRole[] = ['owner', 'admin', 'member']

/** Mức truy cập khai trên mỗi route (`server/contracts/routes.json`, cột `access`). */
export type RouteAccess = 'public' | 'member' | 'admin' | 'owner'

export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Chủ sở hữu',
  admin: 'Quản trị viên',
  member: 'Thành viên',
}

export function isOrgRole(x: unknown): x is OrgRole {
  return x === 'owner' || x === 'admin' || x === 'member'
}

/** Cùng luật với `Access::allows` phía Rust (bảng ca `server/contracts/cases/rbac.json`). */
export function roleAllows(role: OrgRole, access: RouteAccess): boolean {
  switch (access) {
    case 'public':
    case 'member':
      return true
    case 'admin':
      return role === 'admin' || role === 'owner'
    case 'owner':
      return role === 'owner'
  }
}

export function roleFlags(role: OrgRole): { is_admin: boolean; is_owner: boolean } {
  return { is_admin: role === 'admin' || role === 'owner', is_owner: role === 'owner' }
}

/** Khoá quyền giao diện chỉ dành cho Admin/Owner. */
const ADMIN_KEYS: readonly Permission[] = [
  'contacts.export',
  'contacts.catalog',
  'custom_objects.manage',
  'custom_records.export',
  'users.manage',
  'users.export',
  'users.phone_full',
  'roles.manage',
  'org.manage',
  'settings.integrations',
  'settings.features',
  'integrations.webhooks',
  'integrations.ai_admin',
  'social.manage',
  'newsfeed.moderate',
]

/**
 * @deprecated Từ vựng quyền phía giao diện còn giữ tạm cho màn cũ; PR D bỏ hẳn, dùng `roleAllows`/`roleFlags`.
 * Owner/Admin: mọi khoá `true`; Member: mọi khoá trừ khoá của Admin.
 */
export function grantsForRole(role: OrgRole | null | undefined): Grants {
  const admin = role === 'owner' || role === 'admin'
  const out: Grants = {}
  if (role === undefined || role === null) return out
  for (const p of ALL_PERMISSIONS) {
    if (admin || !ADMIN_KEYS.includes(p)) out[p] = true
  }
  return out
}
