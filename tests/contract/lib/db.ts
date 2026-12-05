import * as path from 'node:path'
import bcrypt from 'bcryptjs'
import { expect } from 'vitest'
import pg from 'pg'
import { config } from './config.js'

/**
 * Seed và sửa DB bằng SQL, dùng chung cho Node và Rust (máy chủ hộp đen không có đường nào khác).
 * Mọi mốc thời gian seed là TƯƠNG ĐỐI (`now() - interval '…'`) để response tính theo "hôm nay" không đổi theo ngày chạy.
 * Mọi tổ chức dùng chung bảng (docs/multi-tenant.md); phiên seed gắn tổ chức 1 (`app.org_id`) để cột `org_id` nhận mặc định.
 */
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 4, options: '-c app.org_id=1' })

export async function q<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(sql, params)).rows
}

export async function closeDb(): Promise<void> {
  await pool.end()
}

export type Scope = 'own' | 'team' | 'subtree' | 'all' | null

export interface SeededUser {
  id: number
  email: string
  password: string
}

let seq = 0

/** Tên file ca đang chạy (`04-job-run`): gắn vào tên vai trò/email để hai file không trùng nhau và tên trong response ổn định. */
export function fileTag(): string {
  const p = expect.getState().testPath
  return p ? path.basename(p).replace(/\.test\.ts$/, '') : 'x'
}
/** Mỗi lượt chạy có DB mới nên tên vai trò không cần dấu thời gian (tên vai trò nằm trong response, phải ổn định); email thì cần để chạy lại trên cùng DB không trùng. */
const stamp = Date.now().toString(36)

/** Vai trò của thành viên trong tổ chức (`org_members.role`). */
export type OrgRole = 'owner' | 'admin' | 'member'

/** Khoá quyền cũ chỉ dành cho Admin/Owner (cùng danh sách `grantsForRole` của `@trinity/rbac`): giữ để ca viết theo `grants` suy ra vai trò. */
const ADMIN_PERMISSIONS = new Set([
  'contacts.export', 'contacts.catalog', 'custom_objects.manage', 'custom_records.export', 'users.manage', 'users.export',
  'users.phone_full', 'roles.manage', 'org.manage', 'settings.integrations', 'settings.features', 'integrations.webhooks',
  'integrations.ai_admin', 'social.manage', 'newsfeed.moderate',
])

/** Mô hình 3 vai trò: danh sách quyền cũ chỉ còn dùng để chọn `admin` (có khoá của Admin) hay `member`. */
export function roleForGrants(grants: Record<string, unknown>): OrgRole {
  return Object.keys(grants).some((k) => ADMIN_PERMISSIONS.has(k)) ? 'admin' : 'member'
}

/** Đặt vai trò thành viên của người dùng trong tổ chức mặc định (dòng `org_members` có thể đã được trigger tạo sẵn). */
export async function setRole(userId: number, role: OrgRole): Promise<void> {
  await q(
    `INSERT INTO org_members (org_id, user_id, role) VALUES (trinity_org_id(), $1, $2)
     ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [userId, role],
  )
}

/**
 * Tạo người dùng với vai trò trong tổ chức. `role` rõ ràng thì dùng; không thì suy từ `grants` (khoá của Admin ⇒ `admin`,
 * còn lại `member`). Phạm vi quyền own/team/subtree và cây quản lý không còn: `managerId`/`teamId` bị bỏ qua.
 */
export async function seedUser(opts: {
  label: string
  grants?: Record<string, Scope>
  role?: OrgRole
  password?: string
  /** @deprecated cây quản lý đã bỏ. */
  managerId?: number | null
  /** @deprecated nhóm nay là `org_members.team_id`. */
  teamId?: number | null
}): Promise<SeededUser> {
  seq += 1
  const password = opts.password ?? 'Contract-Pass-123'
  const tag = fileTag()
  const email = `${tag}-${opts.label}-${stamp}-${seq}@contract.test`
  const hash = bcrypt.hashSync(password, 4)
  const [u] = await q<{ id: number }>(
    `INSERT INTO users (email, password_hash, full_name, status, updated_at)
     VALUES ($1, $2, $3, 'active', now()) RETURNING id`,
    [email, hash, `Contract ${opts.label}`],
  )
  await setRole(u.id, opts.role ?? roleForGrants(opts.grants ?? {}))
  return { id: u.id, email, password }
}

/** Người dùng giữ vai trò Admin của tổ chức. */
export async function seedAdmin(label: string, password = 'Contract-Pass-123'): Promise<SeededUser> {
  return seedUser({ label, role: 'admin', password })
}

/**
 * Cho ca "Quản trị cuối cùng": khoá mọi Admin đang hoạt động trừ `keep` (khoá tư cách thành viên, không khoá tài khoản), trả hàm
 * mở khoá lại đúng những người đã khoá. Đăng nhập các người cần dùng TRƯỚC khi gọi (người bị khoá không đăng nhập được).
 */
export async function lockOtherAdmins(keep: number[]): Promise<() => Promise<void>> {
  const rows = await q<{ user_id: number }>(
    `UPDATE org_members SET status = 'locked'
     WHERE org_id = trinity_org_id() AND status = 'active' AND role = 'admin' AND user_id <> ALL($1::int[])
     RETURNING user_id`,
    [keep],
  )
  const ids = rows.map((r) => r.user_id)
  return async () => {
    await q(`UPDATE org_members SET status = 'active' WHERE org_id = trinity_org_id() AND user_id = ANY($1::int[])`, [ids])
  }
}

/**
 * Khoá / mở khoá tư cách thành viên trong tổ chức mặc định (`org_members.status`, #688). `users.status` không còn dùng cho quyền truy cập:
 * khoá người dùng nghĩa là khoá tư cách thành viên.
 */
export async function setMemberStatus(userId: number, status: 'active' | 'locked'): Promise<void> {
  await q(`UPDATE org_members SET status = $2 WHERE org_id = trinity_org_id() AND user_id = $1`, [userId, status])
}

/** Thay cho "thêm quyền vào vai trò": khoá quyền của Admin ⇒ nâng người dùng lên `admin`; khoá khác không còn tác dụng (mọi thành viên đã có). */
export async function grant(userId: number, permission: string, _scope: Scope = null): Promise<void> {
  if (ADMIN_PERMISSIONS.has(permission)) await setRole(userId, 'admin')
}

/** Khách seed với mốc tạo cách đây `daysAgo` ngày (tương đối so với `now()` của DB). */
export async function seedContact(opts: { phone: string; name: string; ownerId: number; daysAgo?: number }): Promise<number> {
  const [c] = await q<{ id: number }>(
    `INSERT INTO contacts (phone, full_name, assigned_to, created_by_id, created_at, updated_at)
     VALUES ($1, $2, $3, $3, now() - ($4 || ' days')::interval, now()) RETURNING id`,
    [opts.phone, opts.name, opts.ownerId, String(opts.daysAgo ?? 0)],
  )
  return c.id
}

export async function setSetting(key: string, value: string): Promise<void> {
  await q(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value`,
    [key, value],
  )
}
