import path from 'node:path'
import type { OrgRole } from '@trinity/rbac'

/**
 * Tài khoản thử theo mô hình ba vai trò của tổ chức (#688, `docs/thanh-vien.md`): Chủ sở hữu, Quản trị, Thành viên.
 * Thông tin đăng nhập CHỈ đọc từ env `E2E_<ROLE>_EMAIL/PASSWORD`.
 *  - `ADMIN`      — tài khoản seed (`SEED_ADMIN_EMAIL`); bản cài mới thì đây là Chủ sở hữu.
 *  - `ORG_ADMIN`  — Quản trị viên.
 *  - `ORG_MEMBER` — Thành viên.
 * Vai trò THẬT luôn đọc từ `/auth/me` của chính phiên (`me.role`), không suy từ tên khoá.
 */
export const ROLES = ['ADMIN', 'ORG_ADMIN', 'ORG_MEMBER'] as const

/**
 * Tài khoản của bộ GHI cũ (`seed/`, `flows/`, chạy bằng `pnpm e2e:full`) — viết cho ma trận quyền trước #688. Giữ khoá để bộ đó
 * còn biên dịch; smoke/rbac không dùng. `seed --sample` vẫn tạo `sale1@`/`truongnhom@` (nay là Thành viên).
 */
export const LEGACY_ROLES = ['SALE', 'LEAD', 'DEPT_HEAD', 'HR'] as const

export const ALL_ROLE_KEYS = [...ROLES, ...LEGACY_ROLES] as const
export type RoleKey = (typeof ALL_ROLE_KEYS)[number]

export const ROLE_LABEL: Record<RoleKey, string> = {
  ADMIN: 'Tài khoản seed',
  ORG_ADMIN: 'Quản trị viên',
  ORG_MEMBER: 'Thành viên',
  SALE: 'Nhân viên kinh doanh (cũ)',
  LEAD: 'Trưởng nhóm (cũ)',
  DEPT_HEAD: 'Trưởng phòng (cũ)',
  HR: 'Nhân sự (cũ)',
}

/** Vai trò mong đợi khi bootstrap tự tạo tài khoản (`helpers/bootstrap.ts`). */
export const PROVISION_ROLE: Partial<Record<RoleKey, Exclude<OrgRole, 'owner'>>> = {
  ORG_ADMIN: 'admin',
  ORG_MEMBER: 'member',
}

export interface Credentials {
  email: string
  password: string
}

export function credentialsFor(role: RoleKey): Credentials | null {
  const email = process.env[`E2E_${role}_EMAIL`]
  const password = process.env[`E2E_${role}_PASSWORD`]
  return email && password ? { email, password } : null
}

export function hasRole(role: RoleKey): boolean {
  return credentialsFor(role) !== null
}

/** Lý do skip chuẩn khi role thiếu env. */
export function missingEnvReason(role: RoleKey): string {
  return `Thiếu env E2E_${role}_EMAIL / E2E_${role}_PASSWORD — bỏ qua role ${role}`
}

export const AUTH_DIR = path.join(__dirname, '..', '.auth')
export function storageStatePath(role: RoleKey): string {
  return path.join(AUTH_DIR, `${role.toLowerCase()}.json`)
}
