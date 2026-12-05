import { request as pwRequest, type APIRequestContext } from '@playwright/test'
import { ORG_FEATURE_KEYS } from '@trinity/rbac'
import { BASE_URL } from './api'
import { PROVISION_ROLE, credentialsFor, type RoleKey } from './roles'

/**
 * Chuẩn bị tổ chức thử trên DB TẠM (CI nightly, `server/scripts/e2e-rust.sh`) — chỉ chạy khi `E2E_BOOTSTRAP=1`.
 * KHÔNG đặt biến này khi trỏ suite vào môi trường thật: mọi bước dưới đây là GHI.
 *
 * Bản cài mới (`trinity seed`) chưa dựng hệ thống (`setup_status = chua_dung`) nên web chỉ hiện wizard «Công ty bạn làm nghề
 * gì?» thay cho mọi trang, và chỉ có một tài khoản (Chủ sở hữu). Bootstrap, bằng tài khoản `ADMIN`:
 *  1. chưa dựng ⇒ `POST /setup/build` ngành «Khác» với mọi phân hệ (smoke mở được mọi trang thay vì màn «đang tắt»);
 *  2. wizard bắt đầu còn hiện ⇒ `PUT /setup/wizard/config {enabled:false}` (wizard có ca test riêng: composer-layout, unit);
 *  3. tạo tài khoản `ORG_ADMIN` (Quản trị) và `ORG_MEMBER` (Thành viên) nếu chưa đăng nhập được — cùng cách
 *     `server/scripts/e2e-provision.mjs`: `POST /users` rồi `PATCH /org/members/:id {role}`.
 * Chạy lại nhiều lần không đổi gì thêm (mỗi bước kiểm trạng thái trước).
 */
export const BOOTSTRAP_ENABLED = process.env.E2E_BOOTSTRAP === '1'

const API = `${BASE_URL.replace(/\/$/, '')}/api/v1`

async function call(ctx: APIRequestContext, method: string, path: string, token: string | null, data?: unknown) {
  const res = await ctx.fetch(`${API}${path}`, {
    method,
    data,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  return res
}

async function must<T>(ctx: APIRequestContext, method: string, path: string, token: string | null, data?: unknown): Promise<T> {
  const res = await call(ctx, method, path, token, data)
  if (!res.ok()) throw new Error(`bootstrap: ${method} ${path} → HTTP ${res.status()}: ${(await res.text()).slice(0, 300)}`)
  return (await res.json().catch(() => ({}))) as T
}

async function login(ctx: APIRequestContext, email: string, password: string): Promise<string | null> {
  const res = await call(ctx, 'POST', '/auth/login', null, { email, password })
  if (!res.ok()) return null
  return ((await res.json()) as { access_token?: string }).access_token ?? null
}

export async function bootstrapOrg(): Promise<string[]> {
  const log: string[] = []
  const owner = credentialsFor('ADMIN')
  if (!owner) throw new Error('bootstrap: thiếu E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD')
  const ctx = await pwRequest.newContext()
  try {
    const token = await login(ctx, owner.email, owner.password)
    if (!token) throw new Error('bootstrap: tài khoản ADMIN không đăng nhập được')

    const st = await must<{ status?: string }>(ctx, 'GET', '/setup/status', token)
    if (st.status === 'chua_dung') {
      const r = await must<{ features?: string[] }>(ctx, 'POST', '/setup/build', token, { industry: 'other', features: ORG_FEATURE_KEYS })
      log.push(`dựng hệ thống: ngành other, ${r.features?.length ?? '?'} phân hệ`)
    }

    const wz = await must<{ enabled?: boolean; completed?: boolean }>(ctx, 'GET', '/setup/wizard', token)
    if (wz.enabled && !wz.completed) {
      await must(ctx, 'PUT', '/setup/wizard/config', token, { enabled: false })
      log.push('tắt wizard bắt đầu')
    }

    for (const [key, role] of Object.entries(PROVISION_ROLE) as [RoleKey, 'admin' | 'member'][]) {
      const cred = credentialsFor(key)
      if (!cred) continue
      if (await login(ctx, cred.email, cred.password)) continue
      const user = await must<{ id: number }>(ctx, 'POST', '/users', token, { email: cred.email, full_name: `E2E ${key}`, password: cred.password })
      if (role !== 'member') await must(ctx, 'PATCH', `/org/members/${user.id}`, token, { role })
      log.push(`tạo tài khoản ${key} (${role})`)
    }
  } finally {
    await ctx.dispose()
  }
  return log
}
