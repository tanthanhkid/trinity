import { afterAll, describe, expect, it } from 'vitest'
import { closeDb, seedUser, type OrgRole } from '../../lib/db.js'
import { api, freshIp } from '../../lib/http.js'
import { golden, snap, type Role } from '../../lib/golden.js'
import { loginAdmin, loginSeeded } from '../../lib/session.js'

afterAll(closeDb)

/**
 * C10 — chuyển từ `crm-kanban-reports-newsfeed.e2e-spec.ts`: kanban boards, báo cáo tổng quan, bảng tin. Mô hình ba vai trò (#688):
 * các route này mức Thành viên (`access = member` ở routes.json) ⇒ không token 401, mọi thành viên 200; luật riêng còn lại là bảng tin
 * (bài của người khác chỉ Quản trị sửa/xoá).
 */
async function as(label: string, role: OrgRole = 'member') {
  const user = await seedUser({ label, role })
  const { token } = await loginSeeded(user)
  return {
    id: user.id,
    get: (p: string) => api.get(p, { token, ip: freshIp() }),
    post: (p: string, body: unknown) => api.post(p, { token, body, ip: freshIp() }),
    del: (p: string) => api.del(p, { token, ip: freshIp() }),
  }
}

describe('GET /kanban/boards — mức Thành viên', () => {
  it('không token → 401', async () => {
    expect((await api.get('/kanban/boards', { ip: freshIp() })).status).toBe(401)
  })

  it('thành viên thường → 200, danh sách hợp lệ', async () => {
    const u = await as('kb-member')
    const res = await u.get('/kanban/boards')
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body)).toBe(true)
  })

  it('admin → 200', async () => {
    const { token } = await loginAdmin()
    expect((await api.get('/kanban/boards', { token, ip: freshIp() })).status).toBe(200)
  })
})

describe('POST /kanban/boards — mức Thành viên', () => {
  it('không token → 401, không tạo board', async () => {
    expect((await api.post('/kanban/boards', { body: { name: 'Board không token', visibility_role_ids: [] }, ip: freshIp() })).status).toBe(401)
  })

  it('thành viên thường → tạo board thành công (200/201)', async () => {
    const u = await as('kb-create-ok')
    const res = await u.post('/kanban/boards', { name: 'Board test hợp đồng', visibility_role_ids: [] })
    expect([200, 201]).toContain(res.status)
    expect((res.body as { name?: string }).name).toBe('Board test hợp đồng')
  })
})

describe('GET /reports/overview — mức Thành viên', () => {
  // Khoảng ngày tương đối so với hôm nay THEO GIỜ VN (máy chủ đọc date_from/date_to là ngày VN), không hằng ngày cứng: lấy ngày UTC
  // thì sau 17:00 UTC `date_to` hụt một ngày và dữ liệu vừa seed rơi ra ngoài khoảng.
  const day = (offset: number) => new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10)
  const RANGE = `?date_from=${day(-27)}&date_to=${day(0)}`

  it('không token → 401', async () => {
    expect((await api.get(`/reports/overview${RANGE}`, { ip: freshIp() })).status).toBe(401)
  })

  it('thành viên thường → 200, không 500 dù chưa có dữ liệu', async () => {
    const u = await as('rp-member')
    const res = await u.get(`/reports/overview${RANGE}`)
    expect(res.status).toBe(200)
    expect(typeof res.body).toBe('object')
    expect(res.body).not.toBeNull()
  })

  // Mọi thành viên thấy toàn bộ dữ liệu tổ chức: golden ghi cho Admin và hai thành viên, phải giống nhau về số liệu.
  it('golden ba vai: admin, leader, sale — cùng số liệu', async () => {
    const leader = await seedUser({ label: 'rp-leader', role: 'member' })
    const sale = await seedUser({ label: 'rp-sale', role: 'member' })
    const tokens: [Role, string][] = [
      ['admin', (await loginAdmin()).token],
      ['leader', (await loginSeeded(leader)).token],
      ['sale', (await loginSeeded(sale)).token],
    ]
    const bodies: unknown[] = []
    for (const [role, token] of tokens) {
      const res = await api.get(`/reports/overview${RANGE}`, { token, ip: freshIp() })
      expect(res.status, role).toBe(200)
      golden('reports-overview', role, snap(res))
      bodies.push(snap(res).body)
    }
    expect(bodies[1]).toEqual(bodies[0])
    expect(bodies[2]).toEqual(bodies[0])
  })
})

describe('Bảng tin — đăng bài mức Thành viên; bài của người khác chỉ Quản trị xoá', () => {
  it('không token → 401', async () => {
    expect((await api.post('/newsfeed', { body: { category: 'training', content: 'nội dung test' }, ip: freshIp() })).status).toBe(401)
  })

  it('thành viên thường → đăng bài thành công', async () => {
    const u = await as('nf-post')
    expect([200, 201]).toContain((await u.post('/newsfeed', { category: 'training', content: 'nội dung test hợp đồng' })).status)
  })

  it('GET /newsfeed/permissions/me: thành viên can_post, không can_moderate; Quản trị can_moderate', async () => {
    const u = await as('nf-perm')
    const res = await u.get('/newsfeed/permissions/me')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ can_post: true, can_moderate: false })
    const a = await as('nf-perm-admin', 'admin')
    expect((await a.get('/newsfeed/permissions/me')).body).toMatchObject({ can_post: true, can_moderate: true })
  })

  it('xoá bài của người khác: thành viên → 403 (bài còn); Quản trị → xoá được', async () => {
    const author = await as('nf-author')
    const other = await as('nf-other')
    const created = await author.post('/newsfeed', { category: 'training', content: 'bài để thử xoá' })
    expect([200, 201]).toContain(created.status)
    const id = (created.body as { id: number }).id
    expect((await other.del(`/newsfeed/${id}`)).status).toBe(403)
    const admin = await as('nf-mod', 'admin')
    expect([200, 204]).toContain((await admin.del(`/newsfeed/${id}`)).status)
  })
})
