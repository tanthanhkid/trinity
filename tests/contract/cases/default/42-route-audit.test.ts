import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { closeDb, seedUser } from '../../lib/db.js'
import { call, freshIp } from '../../lib/http.js'
import { loginSeeded } from '../../lib/session.js'

afterAll(closeDb)

interface Route {
  method: string
  path: string
  access: string
}

/**
 * Kiểm route theo hợp đồng (chuyển từ `route-audit.e2e-spec.ts`, 2 ca), theo ba vai trò (#688): mỗi route khai một mức
 * `public | member | admin | owner | internal` ở `server/contracts/routes.json` (bảng route Rust phải khớp, `trinity check-routes`).
 * Xuất toàn bộ dữ liệu là việc của Quản trị (docs/thanh-vien.md); xuất báo cáo là mức Thành viên.
 */
const ACCESS = ['public', 'member', 'admin', 'owner', 'internal']
const EXPORT_RE = /(export|excel|xlsx|csv|download)/i
const routes = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../server/contracts/routes.json'), 'utf8')) as { routes: Route[] }).routes

describe('kiểm route', () => {
  it('không route nào thiếu mức truy cập / route xuất toàn bộ dữ liệu (ngoài báo cáo) không phải mức Quản trị', () => {
    const missing = routes.filter((r) => !ACCESS.includes(r.access))
    const exportWithoutPerm = routes.filter(
      (r) => EXPORT_RE.test(r.path) && !r.path.startsWith('/api/v1/reports/') && !['public', 'internal', 'admin', 'owner'].includes(r.access),
    )
    expect({ missing: missing.map((r) => `${r.method} ${r.path}`), exportWithoutPerm: exportWithoutPerm.map((r) => `${r.method} ${r.path}`) }).toEqual({
      missing: [],
      exportWithoutPerm: [],
    })
    expect(routes.length).toBeGreaterThan(400)
    // Đúng danh sách xuất toàn bộ dữ liệu của docs/thanh-vien.md là mức Quản trị.
    for (const p of ['/api/v1/contacts/export', '/api/v1/custom-objects/:key/records/export', '/api/v1/users/export']) {
      expect(routes.find((r) => r.method === 'GET' && r.path === p)?.access, p).toBe('admin')
    }
  })

  // Probe máy chủ thật: bảng route phải khớp hành vi, không chỉ khớp file JSON. Mẫu: mọi GET không tham số của mỗi loại truy cập.
  it('probe máy chủ: GET không token ⇒ 401 với route member/admin, không 401 với route public', async () => {
    const plain = routes.filter((r) => r.method === 'GET' && !r.path.includes(':') && !r.path.includes('*'))
    const protectedRoutes = [...plain.filter((r) => r.access === 'member').slice(0, 20), ...plain.filter((r) => r.access === 'admin').slice(0, 10)]
    const publicRoutes = plain.filter((r) => r.access === 'public' && !/(oauth|webhook|authorize|callback)/i.test(r.path)).slice(0, 5)
    expect(protectedRoutes.length).toBeGreaterThan(0)
    for (const r of protectedRoutes) {
      const res = await call('GET', r.path, { ip: freshIp() })
      expect(res.status, `${r.method} ${r.path}`).toBe(401)
    }
    for (const r of publicRoutes) {
      const res = await call('GET', r.path, { ip: freshIp() })
      expect(res.status, `${r.method} ${r.path}`).not.toBe(401)
    }
  })

  it('probe máy chủ: Thành viên GET mọi route Quản trị (không tham số) ⇒ 403', async () => {
    const adminRoutes = routes.filter((r) => r.method === 'GET' && r.access === 'admin' && !r.path.includes(':') && !r.path.includes('*'))
    expect(adminRoutes.length).toBeGreaterThan(10)
    const { token } = await loginSeeded(await seedUser({ label: 'route-audit', role: 'member' }))
    for (const r of adminRoutes) {
      const res = await call('GET', r.path, { token, ip: freshIp() })
      expect(res.status, `${r.method} ${r.path}`).toBe(403)
    }
  })

  it('/health /ready /live là public (không cần token)', async () => {
    for (const p of ['health', 'ready', 'live']) {
      const res = await call('GET', `/api/v1/${p}`, { ip: freshIp() })
      expect(res.status, p).toBe(200)
    }
  })
})
