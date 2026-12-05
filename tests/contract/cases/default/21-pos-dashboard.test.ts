import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb, q, seedContact, seedUser, type SeededUser } from '../../lib/db.js'
import { api, control, freshIp } from '../../lib/http.js'
import { loginAdmin, loginSeeded } from '../../lib/session.js'

const made: SeededUser[] = []
const mk = async (o: Parameters<typeof seedUser>[0]) => {
  const u = await seedUser(o)
  made.push(u)
  return u
}

/** Dọn mọi dòng file này seed (POS, khách mẫu, thông báo) để DB dùng chung không dính rác sang ca khác. */
afterAll(async () => {
  const ids = made.map((u) => u.id)
  await q(`DELETE FROM pos_payments WHERE order_id IN (SELECT id FROM pos_orders WHERE code LIKE 'C11-POS-%')`)
  await q(`DELETE FROM pos_order_items WHERE order_id IN (SELECT id FROM pos_orders WHERE code LIKE 'C11-POS-%')`)
  await q(`DELETE FROM pos_orders WHERE code LIKE 'C11-POS-%'`)
  await q(`DELETE FROM pos_shifts WHERE opened_by = ANY($1)`, [ids])
  await q(`DELETE FROM contacts WHERE phone IN ('0971100001', '0971100002')`)
  await q(`DELETE FROM notification_logs WHERE recipient_id = ANY($1)`, [ids])
  await closeDb()
})

/**
 * Chuyển từ `apps/monolith/test/rbac/pos-dashboard.e2e-spec.ts` (6 ca): POS + Tổng quan. Mô hình ba vai trò (#688): mọi route POS và
 * Tổng quan mức Thành viên ⇒ không token 401; mọi thành viên thấy đơn/ca của nhau và toàn bộ số liệu tổ chức; bộ lọc theo người
 * dùng chỉ thu hẹp (không nới ra ngoài tổ chức).
 */
const o = async (u: SeededUser) => ({ token: (await loginSeeded(u)).token, ip: freshIp() })
const admin = async () => ({ token: (await loginAdmin()).token, ip: freshIp() })

async function seedPaid(owner: number, code: string): Promise<{ id: number; shiftId: number }> {
  const [shift] = await q<{ id: number }>(`INSERT INTO pos_shifts (opened_by, status) VALUES ($1, 'closed') RETURNING id`, [owner])
  const [order] = await q<{ id: number }>(
    `INSERT INTO pos_orders (code, shift_id, status, created_by, paid_by, paid_at, total)
     VALUES ($1, $2, 'paid', $3, $3, now(), 1000) RETURNING id`,
    [code, shift.id, owner],
  )
  return { id: order.id, shiftId: shift.id }
}

describe('POS + Tổng quan: quyền + phạm vi', () => {
  beforeAll(async () => {
    await control.flushCache()
  })

  it('không token → 401 ở route POS; thành viên đọc đơn, báo cáo ngày, sửa cấu hình POS', async () => {
    for (const p of ['/pos/orders', '/pos/reports/daily', '/pos/settings', '/pos/shifts/current']) {
      expect((await api.get(p, { ip: freshIp() })).status, p).toBe(401)
    }
    expect((await api.patch('/pos/settings', { ip: freshIp(), body: {} })).status).toBe(401)
    const seller = await mk({ label: 'seller', role: 'member' })
    expect((await api.get('/pos/orders', await o(seller))).status).toBe(200)
    expect((await api.get('/pos/reports/daily', await o(seller))).status).toBe(200)
    expect((await api.patch('/pos/settings', { ...(await o(seller)), body: {} })).status).toBe(200)
  })

  it('thành viên thấy đơn đã thu và ca của người khác (không còn phạm vi own); id không tồn tại → 404', async () => {
    const a = await mk({ label: 'a', role: 'member' })
    const b = await mk({ label: 'b', role: 'member' })
    const orderB = await seedPaid(b.id, 'C11-POS-0001')
    expect((await api.get(`/pos/orders/${orderB.id}`, await o(a))).status).toBe(200)
    const list = await api.get('/pos/orders', await o(a))
    expect(list.status).toBe(200)
    expect((list.body as { data: { id: number }[] }).data.map((x) => x.id)).toContain(orderB.id)
    expect((await api.get(`/pos/shifts/${orderB.shiftId}/summary`, await o(a))).status).toBe(200)
    expect((await api.get('/pos/orders/999999', await o(a))).status).toBe(404)
    expect((await api.get('/pos/shifts/999999/summary', await o(a))).status).toBe(404)
  })

  it('huỷ đơn đã thu: không token → 401; thành viên → 201', async () => {
    const seller = await mk({ label: 'seller2', role: 'member' })
    const order = await seedPaid(seller.id, 'C11-POS-0002')
    expect((await api.post(`/pos/orders/${order.id}/void`, { ip: freshIp(), body: { reason: 'sai' } })).status).toBe(401)
    const other = await mk({ label: 'mgr', role: 'member' })
    expect((await api.post(`/pos/orders/${order.id}/void`, { ...(await o(other)), body: { reason: 'sai' } })).status).toBe(201)
  })

  it('Tổng quan: không token → 401; thành viên → 200 ở tổng quan, roster, lọc theo người', async () => {
    for (const p of ['/reports/dashboard-overview', '/reports/dashboard-filter-roster', '/reports/dashboard-tasks']) {
      expect((await api.get(p, { ip: freshIp() })).status, p).toBe(401)
    }
    const m = await mk({ label: 'own', role: 'member' })
    expect((await api.get('/reports/dashboard-overview', await o(m))).status).toBe(200)
    expect((await api.get('/reports/dashboard-filter-roster', await o(m))).status).toBe(200)
    expect((await api.get('/reports/dashboard-tasks?user_id=1', await o(m))).status).toBe(200)
  })

  it('Tổng quan: thành viên thấy số liệu của mọi người; lọc theo người chỉ thu hẹp, người ngoài tổ chức → rỗng', async () => {
    const viewer = await mk({ label: 'lead', role: 'member' })
    const u1 = await mk({ label: 'inteam', role: 'member' })
    const u2 = await mk({ label: 'outsider', role: 'member' })
    await seedContact({ phone: '0971100001', name: 'c11-dash-in', ownerId: u1.id })
    await seedContact({ phone: '0971100002', name: 'c11-dash-out', ownerId: u2.id })
    await control.flushCache()
    const total = async (query = ''): Promise<number> => {
      const r = await api.get(`/reports/dashboard-overview${query}`, await o(viewer))
      expect(r.status).toBe(200)
      return (r.body as { customers: { total: number } }).customers.total
    }
    expect(await total()).toBeGreaterThanOrEqual(2)
    expect(await total(`?user_id=${u1.id}`)).toBe(1)
    expect(await total(`?user_id=${u2.id}`)).toBe(1)
    expect(await total('?user_id=999999')).toBe(0)
    const roster = await api.get('/reports/dashboard-filter-roster', await o(viewer))
    expect(roster.status).toBe(200)
    expect(JSON.stringify(roster.body)).toContain(`"id":${u2.id}`)
  })

  it('Quản trị: mọi route POS/Tổng quan qua, roster + lọc dùng được', async () => {
    const other = await mk({ label: 'other', role: 'member' })
    const order = await seedPaid(other.id, 'C11-POS-0003')
    expect((await api.get(`/pos/orders/${order.id}`, await admin())).status).toBe(200)
    expect((await api.get('/pos/reports/daily', await admin())).status).toBe(200)
    expect((await api.get('/reports/dashboard-filter-roster', await admin())).status).toBe(200)
    const ov = await api.get(`/reports/dashboard-overview?user_id=${other.id}`, await admin())
    expect(ov.status).toBe(200)
    expect((ov.body as { scope_label: string }).scope_label).toBe('theo bộ lọc')
  })
})
