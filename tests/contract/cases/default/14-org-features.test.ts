import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb, q, seedUser, setSetting } from '../../lib/db.js'
import { api, control, freshIp } from '../../lib/http.js'
import { golden, snap } from '../../lib/golden.js'
import { loginSeeded } from '../../lib/session.js'

// Khôi phục `setup_status` và `org_features` như trước file này (các file sau chạy chung DB và máy chủ).
let saved: Record<string, string | null> = {}
beforeAll(async () => {
  const rows = await q<{ key: string; value: string }>(`SELECT key, value FROM settings WHERE key IN ('setup_status', 'org_features')`)
  saved = { setup_status: null, org_features: null, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) }
})
afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === null) await q(`DELETE FROM settings WHERE key = $1`, [key])
    else await setSetting(key, value)
  }
  await control.flushCache()
  await closeDb()
})

/**
 * C08, từ `org-features.e2e-spec.ts` (4 ca). "Tính năng của tổ chức": GET mức Thành viên, PUT mức Quản trị (#688); cập nhật một phần;
 * công tắc ĐỘC LẬP phân quyền (route kanban không gắn `org_feature`). Các ca chạy tuần tự trên cùng DB nên mỗi ca xoá khoá `org_features` ở đầu.
 */
const reset = async (): Promise<void> => {
  await q(`DELETE FROM settings WHERE key = 'org_features'`)
  // DB mới seed ở trạng thái "chưa dựng quy trình" (module cứng tắt theo mặc định); ca gốc chạy trên hệ thống đã dựng ⇒ bật hết.
  await setSetting('setup_status', 'da_dung')
  await control.flushCache()
}
const tok = async (u: Awaited<ReturnType<typeof seedUser>>): Promise<string> => (await loginSeeded(u)).token
const put = (t: string, body: unknown) => api.put('/settings/org-features', { token: t, body, ip: freshIp() })
const getFeatures = (t: string) => api.get('/settings/org-features', { token: t, ip: freshIp() })

describe('Org features', () => {
  it('GET không token → 401; user thường đọc được, mặc định bật hết', async () => {
    await reset()
    expect((await api.get('/settings/org-features', { ip: freshIp() })).status).toBe(401)
    const u = await seedUser({ label: 'reader', role: 'member' })
    const res = await getFeatures(await tok(u))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ contacts: true, kanban: true })
    golden('org-features-default', 'sale', snap(res))
  })

  it('PUT: không token → 401; Thành viên → 403 (route Quản trị), không lưu gì', async () => {
    await reset()
    expect((await api.put('/settings/org-features', { body: { kanban: false }, ip: freshIp() })).status).toBe(401)
    const u = await seedUser({ label: 'no-features', role: 'member' })
    const t = await tok(u)
    expect((await put(t, { kanban: false })).status).toBe(403)
    expect((await getFeatures(t)).body).toMatchObject({ kanban: true })
  })

  it('PUT bởi Quản trị → lưu một phần; người khác thấy ngay; giá trị rác → 400; khoá lạ không được lưu', async () => {
    await reset()
    const admin = await seedUser({ label: 'admin', role: 'admin' })
    const other = await seedUser({ label: 'other', role: 'member' })
    const at = await tok(admin)
    expect((await put(at, { kanban: false })).status).toBe(200)
    expect((await put(at, { pos: false })).status).toBe(200)
    const res = await getFeatures(await tok(other))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ kanban: false, pos: false })
    golden('org-features-partial', 'sale', snap(res))
    // Khoá lạ: hộp đen chạy với cấu hình thật nên có thể trả 400 (forbidNonWhitelisted) hoặc nhận rồi bỏ qua; bắt buộc là KHÔNG lọt vào dữ liệu.
    const hack = await put(at, { hack: true })
    golden('org-features-unknown-key', 'sale', snap(hack))
    const after = await getFeatures(await tok(other))
    expect(after.body).not.toHaveProperty('hack')
    expect((await put(at, { kanban: 'no' })).status).toBe(400)
  })

  it('tắt kanban KHÔNG thay kiểm quyền: API công việc vẫn 401 khi không token, thành viên vẫn dùng được (công tắc chỉ là giao diện)', async () => {
    await reset()
    const admin = await seedUser({ label: 'admin2', role: 'admin' })
    expect((await put(await tok(admin), { kanban: false })).status).toBe(200)
    expect((await api.get('/kanban/boards', { ip: freshIp() })).status).toBe(401)
    const u = await seedUser({ label: 'plain', role: 'member' })
    const res = await api.get('/kanban/boards', { token: await tok(u), ip: freshIp() })
    expect(res.status).toBe(200)
    await reset()
  })
})
