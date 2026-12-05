import { afterAll, describe, expect, it } from 'vitest'
import { closeDb, q, seedUser, setMemberStatus, type Scope } from '../../lib/db.js'
import { api, call, freshIp } from '../../lib/http.js'
import { loginAdmin, loginSeeded, registerCompany } from '../../lib/session.js'

/**
 * Chuyển từ `apps/monolith/test/rbac/auth-users.e2e-spec.ts` (37 ca), viết lại theo ba vai trò (#688): `grants` chỉ suy vai trò (khoá của
 * Quản trị như `users.manage`, `settings.integrations` ⇒ admin; còn lại member). Route theo cột `access` của routes.json: đọc người dùng
 * mức Thành viên (thấy mọi người, SĐT đầy đủ), quản lý người dùng mức Quản trị, xoá vĩnh viễn mức Chủ sở hữu.
 * Không import mã backend. Mỗi ca tự tạo người dùng riêng nên không phụ thuộc thứ tự và không cần dọn giữa các ca.
 */
afterAll(closeDb)

type Grants = Record<string, Scope | true>
interface U {
  id: number
  token: string
}

/** Tạo người dùng + vai trò riêng với đúng quyền (`true` = quyền không phạm vi), đăng nhập, trả id + token. */
async function user(grants: Grants = {}, opts: { managerId?: number } = {}): Promise<U> {
  const mapped: Record<string, Scope> = {}
  for (const [k, v] of Object.entries(grants)) mapped[k] = v === true ? null : v
  const s = await seedUser({ label: 'au', grants: mapped, managerId: opts.managerId })
  const sess = await loginSeeded(s)
  return { id: s.id, token: sess.token }
}

const ip = (): { ip: string } => ({ ip: freshIp() })
const get = (p: string, u?: U) => api.get(p, { token: u?.token, ...ip() })
const post = (p: string, u: U, body?: unknown) => api.post(p, { token: u.token, body, ...ip() })
const patch = (p: string, u: U, body?: unknown) => api.patch(p, { token: u.token, body, ...ip() })
const put = (p: string, u: U, body?: unknown) => api.put(p, { token: u.token, body, ...ip() })
const del = (p: string, u: U) => api.del(p, { token: u.token, ...ip() })
const ids = (res: { body: unknown }): number[] => ((res.body as { data: { id: number }[] }).data ?? []).map((r) => r.id)

/** Tìm một người trong `GET /users` theo email (duy nhất): danh sách phân trang, người mới seed có thể ngoài trang đầu. */
const findUser = async (viewer: U, target: { id: number; email: string }) => {
  const res = await get(`/users?search=${encodeURIComponent(target.email)}&limit=50`, viewer)
  expect(res.status).toBe(200)
  return (res.body as { data: { id: number; phone: string }[] }).data.find((r) => r.id === target.id)
}

describe('GET /users — mức Thành viên', () => {
  it('không token → 401', async () => {
    expect((await get('/users')).status).toBe(401)
  })

  it('thành viên thấy mọi người trong tổ chức (không còn phạm vi own/team), không thấy người tổ chức khác', async () => {
    const other = await seedUser({ label: 'au-other', role: 'member' })
    const u = await user({})
    expect(await findUser(u, { id: u.id, email: (await q<{ email: string }>('SELECT email FROM users WHERE id = $1', [u.id]))[0].email })).toBeDefined()
    expect(await findUser(u, other)).toBeDefined()
    const second = await registerCompany('Công ty au khác')
    expect((await findUser(u, { id: -1, email: second.email }))).toBeUndefined()
    const res = await get(`/users?search=${encodeURIComponent(second.email)}&limit=50`, u)
    expect((res.body as { data: unknown[] }).data).toHaveLength(0)
  })

  it('SĐT người dùng luôn đầy đủ với mọi thành viên', async () => {
    const target = await seedUser({ label: 'au-phone', role: 'member' })
    await q(`UPDATE users SET phone = '0912345678' WHERE id = $1`, [target.id])
    expect((await findUser(await user({}), target))?.phone).toBe('0912345678')
    expect((await findUser(await user({ 'users.manage': 'all' }), target))?.phone).toBe('0912345678')
  })
})

describe('GET /users/export — Mẫu C export', () => {
  it('không có users.export → 403', async () => {
    const u = await user({ 'users.view': 'all' })
    expect((await get('/users/export', u)).status).toBe(403)
  })

  it('có users.export → 200, đúng content-type xlsx', async () => {
    const u = await user({ 'users.export': 'all' })
    const res = await get('/users/export', u)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('spreadsheetml')
  })
})

describe('GET /users/:id — mức Thành viên', () => {
  it('người khác trong tổ chức → 200; id không tồn tại → 404; người tổ chức khác → 404', async () => {
    const other = await user()
    const u = await user({})
    expect((await get(`/users/${other.id}`, u)).status).toBe(200)
    expect((await get('/users/999999', u)).status).toBe(404)
    const second = await registerCompany('Công ty au khác 2')
    expect((await get(`/users/${second.session.user.id}`, u)).status).toBe(404)
  })

  it('chính mình → 200', async () => {
    const u = await user({})
    const res = await get(`/users/${u.id}`, u)
    expect(res.status).toBe(200)
    expect((res.body as { id: number }).id).toBe(u.id)
  })
})

describe('POST /users — tạo mới', () => {
  it('không có users.manage → 403', async () => {
    const u = await user({})
    const res = await post('/users', u, { email: 'new1@contract.test', full_name: 'New 1', password: 'password123' })
    expect(res.status).toBe(403)
  })

  it('có users.manage → 201, KHÔNG cần role', async () => {
    const u = await user({ 'users.manage': 'all' })
    const email = `new2-${Date.now().toString(36)}@contract.test`
    const res = await post('/users', u, { email, full_name: 'New 2', password: 'password123' })
    expect(res.status).toBe(201)
    expect((res.body as { email: string }).email).toBe(email)
  })
})

describe('PATCH /users/:id — sửa + chống leo thang', () => {
  it('tự sửa chính mình → 403', async () => {
    const u = await user({ 'users.manage': 'all' })
    expect((await patch(`/users/${u.id}`, u, { full_name: 'X' })).status).toBe(403)
  })

  it('Thành viên sửa người khác → 403 (route Quản trị), tên không đổi', async () => {
    const other = await user()
    const u = await user({})
    expect((await patch(`/users/${other.id}`, u, { full_name: 'X' })).status).toBe(403)
    expect((await q<{ full_name: string }>('SELECT full_name FROM users WHERE id = $1', [other.id]))[0].full_name).not.toBe('X')
  })

  it('Quản trị không đụng được Chủ sở hữu (khoá/sửa) → 403', async () => {
    const [owner] = await q<{ user_id: number }>(`SELECT user_id FROM org_members WHERE org_id = trinity_org_id() AND role = 'owner'`)
    const actor = await user({ 'users.manage': 'all' })
    expect((await patch(`/users/${owner.user_id}`, actor, { status: 'locked' })).status).toBe(403)
    expect((await q<{ status: string }>(`SELECT status FROM org_members WHERE org_id = trinity_org_id() AND user_id = $1`, [owner.user_id]))[0].status).toBe('active')
  })

  it('Quản trị sửa Thành viên → 200', async () => {
    const target = await user({})
    const actor = await user({ 'users.manage': 'all' })
    const res = await patch(`/users/${target.id}`, actor, { full_name: 'Đổi tên' })
    expect(res.status).toBe(200)
    expect((res.body as { full_name: string }).full_name).toBe('Đổi tên')
  })
})

describe('PATCH /users/:id/reset-password', () => {
  it('không có users.manage → 403', async () => {
    const target = await user()
    const u = await user({})
    expect((await patch(`/users/${target.id}/reset-password`, u, { password: 'NewPassword123' })).status).toBe(403)
  })

  it('hợp lệ → 200, KHÔNG trả password trong response', async () => {
    const target = await user()
    const actor = await user({ 'users.manage': 'all' })
    const res = await patch(`/users/${target.id}/reset-password`, actor, { password: 'NewPassword123' })
    expect(res.status).toBe(200)
    expect(res.body).not.toHaveProperty('password')
  })
})

describe('DELETE /users/:id/permanent — mức Chủ sở hữu', () => {
  it('Thành viên và Quản trị → 403, người bị xoá vẫn là thành viên', async () => {
    const other = await user()
    expect((await del(`/users/${other.id}/permanent`, await user({}))).status).toBe(403)
    expect((await del(`/users/${other.id}/permanent`, await user({ 'users.manage': 'all' }))).status).toBe(403)
    expect(await q(`SELECT 1 FROM org_members WHERE org_id = trinity_org_id() AND user_id = $1 AND removed_at IS NULL`, [other.id])).toHaveLength(1)
  })

  it('Chủ sở hữu → 200', async () => {
    const target = await user()
    const [owner] = await q<{ user_id: number }>(`SELECT user_id FROM org_members WHERE org_id = trinity_org_id() AND role = 'owner'`)
    const admin = await loginAdmin()
    expect(admin.user.id ?? owner.user_id).toBe(owner.user_id)
    expect((await api.del(`/users/${target.id}/permanent`, { token: admin.token, ip: freshIp() })).status).toBe(200)
  })

  it('Chủ sở hữu: id không phải số → 400; id không tồn tại → 404', async () => {
    const admin = await loginAdmin()
    expect((await api.del('/users/abc/permanent', { token: admin.token, ip: freshIp() })).status).toBe(400)
    expect((await api.del('/users/999999/permanent', { token: admin.token, ip: freshIp() })).status).toBe(404)
  })
})

describe('GET /users/me/pinned-menu — @AuthOnly, không cần quyền nghiệp vụ', () => {
  it('không token → 401', async () => {
    expect((await get('/users/me/pinned-menu')).status).toBe(401)
  })

  it('bất kỳ user đăng nhập nào (grants rỗng) → 200', async () => {
    const u = await user({})
    expect((await get('/users/me/pinned-menu', u)).status).toBe(200)
  })
})

describe('PUT /users/me/pinned-menu — ghim mục bảng tuỳ biến', () => {
  it('ghim/bỏ ghim bảng tuỳ biến (custom_<key>), trả lại đúng; bảng đã xoá thì tự rơi khỏi danh sách', async () => {
    const u = await user({})
    const key = `ghim_${Date.now().toString(36)}`
    const [obj] = await q<{ id: number }>(`INSERT INTO custom_objects (key, label, label_plural, updated_at) VALUES ($1, 'Ghi danh', 'Ghi danh', now()) RETURNING id`, [key])
    const res = await put('/users/me/pinned-menu', u, { keys: ['contacts', `custom_${key}`] })
    expect(res.status).toBe(200)
    expect((res.body as { keys: string[] }).keys).toEqual(['contacts', `custom_${key}`])
    expect(((await get('/users/me/pinned-menu', u)).body as { keys: string[] }).keys).toEqual(['contacts', `custom_${key}`])

    await q(`UPDATE custom_objects SET deleted_at = now() WHERE id = $1`, [obj.id])
    expect(((await get('/users/me/pinned-menu', u)).body as { keys: string[] }).keys).toEqual(['contacts'])

    const cleared = await put('/users/me/pinned-menu', u, { keys: [] })
    expect(cleared.status).toBe(200)
    expect((cleared.body as { keys: string[] }).keys).toEqual([])
  })

  it('bảng không tồn tại: bỏ qua im lặng (200), không lưu khoá ma', async () => {
    const u = await user({})
    const res = await put('/users/me/pinned-menu', u, { keys: ['kanban', 'custom_khong_co_that'] })
    expect(res.status).toBe(200)
    expect((res.body as { keys: string[] }).keys).toEqual(['kanban'])
  })

  it('khoá rác → 400', async () => {
    const u = await user({})
    for (const bad of ['custom_', 'custom_A', 'x:ghi_danh', 'custom_a b', 'bat_ky_gi']) {
      expect((await put('/users/me/pinned-menu', u, { keys: [bad] })).status, bad).toBe(400)
    }
  })
})

describe('PATCH /users/:id/team', () => {
  it('không có users.manage → 403', async () => {
    const target = await user()
    const [team] = await q<{ id: number }>(`INSERT INTO teams (name) VALUES ($1) RETURNING id`, [`Team-${Date.now()}`])
    const u = await user({})
    expect((await patch(`/users/${target.id}/team`, u, { team_id: team.id })).status).toBe(403)
  })

  it('có users.manage, trong scope → 200', async () => {
    const target = await user()
    const [team] = await q<{ id: number }>(`INSERT INTO teams (name) VALUES ($1) RETURNING id`, [`Team-${Date.now()}-2`])
    const actor = await user({ 'users.manage': 'all' })
    const res = await patch(`/users/${target.id}/team`, actor, { team_id: team.id })
    expect(res.status).toBe(200)
    expect((res.body as { team_id: number }).team_id).toBe(team.id)
  })
})

describe('GET/POST /auth/teams — deprecated, đọc @AuthOnly + ghi org.manage', () => {
  it('GET không cần quyền nghiệp vụ (chỉ cần đăng nhập)', async () => {
    const u = await user({})
    expect((await get('/auth/teams', u)).status).toBe(200)
  })

  it('POST không có org.manage → 403', async () => {
    const u = await user({})
    expect((await post('/auth/teams', u, { name: `T-${Date.now()}`, leadUserId: u.id })).status).toBe(403)
  })

  it('POST có org.manage → 201', async () => {
    const u = await user({ 'org.manage': true })
    expect((await post('/auth/teams', u, { name: `T-${Date.now()}`, leadUserId: u.id })).status).toBe(201)
  })
})

describe('API keys — mức Quản trị', () => {
  it('GET /api-keys Thành viên → 403', async () => {
    const u = await user({})
    expect((await get('/api-keys', u)).status).toBe(403)
  })

  it('POST /api-keys owner không còn là thành viên hoạt động (bị khoá) hoặc không tồn tại → 400', async () => {
    const admin = await user({ 'settings.integrations': true })
    const owner = await user({})
    await setMemberStatus(owner.id, 'locked')
    expect((await post('/api-keys', admin, { name: 'Key test', scopes: ['auth:login'], owner_user_id: owner.id })).status).toBe(400)
    expect((await post('/api-keys', admin, { name: 'Key test', scopes: ['auth:login'], owner_user_id: 999999 })).status).toBe(400)
  })

  it('POST /api-keys owner là Thành viên đang hoạt động → 201', async () => {
    const admin = await user({ 'settings.integrations': true })
    const owner = await user({})
    const res = await post('/api-keys', admin, { name: 'Key test 2', scopes: ['auth:login'], owner_user_id: owner.id })
    expect(res.status).toBe(201)
    expect((res.body as { plain_key: string }).plain_key).toMatch(/^trinity_live_/)
  })
})

// `login-wifi-check` đã gỡ cùng chấm công (#686); `single-session` là cài đặt đăng nhập còn lại cùng mẫu đọc Thành viên / ghi Quản trị.
describe('Auth settings — đọc mức Thành viên, ghi mức Quản trị', () => {
  it('GET single-session: không token → 401; bất kỳ thành viên nào → 200', async () => {
    expect((await get('/auth/settings/single-session')).status).toBe(401)
    expect((await get('/auth/settings/single-session', await user({}))).status).toBe(200)
  })

  it('PATCH single-session Thành viên → 403', async () => {
    const u = await user({})
    // Gửi `enabled: false` (giá trị vô hại): nếu cổng quyền hỏng thì ca đỏ mà không bật một-phiên cho cả hồ sơ.
    expect((await patch('/auth/settings/single-session', u, { enabled: false })).status).toBe(403)
  })

  it('PATCH single-session Quản trị → 200', async () => {
    const u = await user({ 'settings.integrations': true })
    expect((await patch('/auth/settings/single-session', u, { enabled: false })).status).toBe(200)
  })
})

describe('Health — @Public, không cần token', () => {
  it('GET /health → 200 không token', async () => {
    expect((await call('GET', '/api/v1/health', ip())).status).toBe(200)
  })
})

describe('Phiên đăng nhập — blacklist dùng CHUNG 1 instance', () => {
  it('POST /auth/logout → access token cũ bị 401 ngay', async () => {
    const u = await user({})
    expect((await get('/auth/me', u)).status).toBe(200)
    expect((await post('/auth/logout', u)).status).toBe(200)
    expect((await get('/auth/me', u)).status).toBe(401)
  })
})
