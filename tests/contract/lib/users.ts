import { seedUser, type OrgRole, type Scope } from './db.js'
import { loginSeeded } from './session.js'

export interface U {
  id: number
  token: string
}

/** Người dùng đăng nhập thật, trả id + token. Vai trò suy từ `grants` (khoá của Admin ⇒ admin, còn lại member) hoặc `opts.role`. */
export async function makeUser(grants: Record<string, Scope | true> = {}, opts: { managerId?: number; role?: OrgRole } = {}): Promise<U> {
  const mapped: Record<string, Scope> = {}
  for (const [k, v] of Object.entries(grants)) mapped[k] = v === true ? null : v
  const s = await seedUser({ label: 'u', grants: mapped, managerId: opts.managerId, role: opts.role })
  return { id: s.id, token: (await loginSeeded(s)).token }
}
