import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { closeDb, seedAdmin, seedUser } from '../../lib/db.js'
import { api, freshIp } from '../../lib/http.js'
import { loginSeeded } from '../../lib/session.js'

afterAll(closeDb)

/** Smoke của vai trò tổ chức: `/auth/me`, vai trò Admin/Member, không token, danh sách vai trò của hợp đồng. */
interface Me {
  role: string
  isAdmin: boolean
  isOwner: boolean
  org: { id: number; name: string; role: string; role_name: string }
  orgs: { id: number; role: string }[]
  user: { id: number }
  permissions?: unknown
  roles?: unknown
}

describe('smoke vai trò', () => {
  it('GET /auth/me với thành viên thường → role member, isAdmin false, không còn permissions/roles', async () => {
    const u = await seedUser({ label: 'smoke-member', role: 'member' })
    const s = await loginSeeded(u)
    const res = await api.get('/auth/me', { token: s.token, ip: freshIp() })
    expect(res.status).toBe(200)
    const b = res.body as Me
    expect(b).toMatchObject({ role: 'member', isAdmin: false, isOwner: false })
    expect(b.org.role).toBe('member')
    expect(b.orgs.length).toBeGreaterThan(0)
    expect(b.user.id).toBe(u.id)
    expect(b.permissions).toBeUndefined()
    expect(b.roles).toBeUndefined()
  })

  it('GET /auth/me với Admin → role admin, isAdmin true, isOwner false', async () => {
    const u = await seedAdmin('smoke-admin')
    const s = await loginSeeded(u)
    const res = await api.get('/auth/me', { token: s.token, ip: freshIp() })
    expect(res.status).toBe(200)
    expect(res.body as Me).toMatchObject({ role: 'admin', isAdmin: true, isOwner: false })
  })

  it('GET /auth/me không token → 401', async () => {
    expect((await api.get('/auth/me', { ip: freshIp() })).status).toBe(401)
  })

  it('hợp đồng rbac.json chỉ còn ba vai trò owner/admin/member', () => {
    const c = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../server/contracts/rbac.json'), 'utf8')) as { roles: string[] }
    expect(c.roles).toEqual(['owner', 'admin', 'member'])
  })
})
