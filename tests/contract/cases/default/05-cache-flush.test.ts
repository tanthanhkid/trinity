import { afterAll, describe, expect, it } from 'vitest'
import { closeDb, seedUser, setRole } from '../../lib/db.js'
import { api, control, freshIp } from '../../lib/http.js'
import { loginSeeded } from '../../lib/session.js'

afterAll(closeDb)

/**
 * Mô hình ba vai trò (#688): guard đọc tư cách thành viên (`org_members.role`) ở MỖI request, không cache. Đổi vai trò bằng SQL có hiệu lực
 * ngay request kế tiếp (không cần xoá cache); API điều khiển xoá cache vẫn chạy được và không làm sai kết quả.
 */
describe('sửa vai trò trong DB rồi xoá cache bằng API điều khiển', () => {
  it('nâng/hạ vai trò bằng SQL có hiệu lực ngay ở route Quản trị; xoá cache không đổi kết quả', async () => {
    const u = await seedUser({ label: 'cache', role: 'member' })
    const s = await loginSeeded(u)
    // Route mức Thành viên: luôn được.
    expect((await api.get('/contacts?limit=1', { token: s.token, ip: freshIp() })).status).toBe(200)
    // Route mức Quản trị: Thành viên bị 403.
    expect((await api.get('/api-keys', { token: s.token, ip: freshIp() })).status).toBe(403)
    await setRole(u.id, 'admin')
    expect((await api.get('/api-keys', { token: s.token, ip: freshIp() })).status).toBe(200)
    const flush = await control.flushCache()
    expect(flush.status).toBe(200)
    expect((await api.get('/api-keys', { token: s.token, ip: freshIp() })).status).toBe(200)
    // Hạ lại Thành viên: mất quyền ngay, cùng token.
    await setRole(u.id, 'member')
    expect((await api.get('/api-keys', { token: s.token, ip: freshIp() })).status).toBe(403)
  })
})
