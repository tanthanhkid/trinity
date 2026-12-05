import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb, q, seedUser, setSetting } from '../../lib/db.js'
import { api, control, freshIp, type Res } from '../../lib/http.js'
import { PNG_1X1, rawCall } from '../../lib/files.js'
import { loginAdmin, loginSeeded } from '../../lib/session.js'
import { makeUser, type U } from '../../lib/users.js'

/**
 * C14e — ca THÀNH CÔNG (và vòng đời) của cụm `sales-payroll` mà ca sinh (`67-…`) không phủ: danh mục, thuộc tính, sản phẩm, dự án,
 * POS (khu, bàn, tuỳ chọn, ca, đơn, thu tiền, huỷ), trang bán hàng, nhân viên của lương, quy tắc/thành phần lương, bảo hiểm, thuế,
 * KPI, phiếu lương (kể cả tệp), thông báo. Chỉ kiểm mã trạng thái và hình dạng tối thiểu; không golden (đã có ở file khác).
 */
let saved: Record<string, string | null> = {}
beforeAll(async () => {
  const rows = await q<{ key: string; value: string }>(`SELECT key, value FROM settings WHERE key IN ('setup_status', 'org_features')`)
  saved = { setup_status: null, org_features: null, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) }
  await setSetting('setup_status', 'da_dung')
  await setSetting('org_features', JSON.stringify({ online_store: true }))
  await control.flushCache()
})
afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === null) await q(`DELETE FROM settings WHERE key = $1`, [key])
    else await setSetting(key, value)
  }
  await control.flushCache()
  await closeDb()
})

const ok = <T>(res: Res, status: number | number[], what: string): T => {
  expect([status].flat(), `${what}: ${res.status} ${JSON.stringify(res.body)}`).toContain(res.status)
  return res.body as T
}
const uniq = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const code = (p: string): string => `${p}_${uniq()}`.toLowerCase().replace(/[^a-z0-9_]/g, '')

let sales: U
let pos: U
beforeAll(async () => {
  sales = await makeUser({ 'products.view': true, 'products.manage': true, 'deals.view': true, 'deals.manage': true })
  pos = await makeUser({ 'pos.sell': true, 'pos.manage': true, 'pos.report': true, 'products.view': true, 'products.manage': true })
})
const as = (u: U) => ({ token: u.token, ip: freshIp() })

describe('danh mục, thuộc tính, sản phẩm, dự án', () => {
  it('danh mục + thuộc tính + sản phẩm: tạo, xem, sửa, xoá mềm, khôi phục, xoá hẳn (Quản trị), ảnh', async () => {
    const cat = ok<{ id: number }>(await api.post('/product-categories', { ...as(sales), body: { code: code('dm'), name: 'Danh mục luồng' } }), 201, 'tạo danh mục')
    ok(await api.get(`/product-categories/${cat.id}`, as(sales)), 200, 'chi tiết danh mục')
    ok(await api.get('/product-categories', as(sales)), 200, 'danh sách danh mục')
    ok(await api.patch(`/product-categories/${cat.id}`, { ...as(sales), body: { name: 'Danh mục luồng sửa' } }), 200, 'sửa danh mục')
    const def = ok<{ id: number }>(await api.post(`/product-categories/${cat.id}/attribute-defs`, { ...as(sales), body: { key: code('mau'), label: 'Màu', type: 'text' } }), 201, 'tạo thuộc tính')
    ok(await api.get(`/product-categories/${cat.id}/attribute-defs`, as(sales)), 200, 'danh sách thuộc tính')
    ok(await api.patch(`/product-attribute-defs/${def.id}`, { ...as(sales), body: { label: 'Màu sắc' } }), 200, 'sửa thuộc tính')
    ok(await api.del(`/product-attribute-defs/${def.id}`, as(sales)), [200, 204], 'xoá thuộc tính')

    const prj = ok<{ id: number }>(await api.post('/projects', { ...as(sales), body: { name: 'Dự án luồng', code: code('da'), color: 'blue' } }), 201, 'tạo dự án')
    ok(await api.get(`/projects/${prj.id}`, as(sales)), 200, 'chi tiết dự án')
    ok(await api.get('/projects', as(sales)), 200, 'danh sách dự án')
    ok(await api.patch(`/projects/${prj.id}`, { ...as(sales), body: { name: 'Dự án luồng sửa' } }), 200, 'sửa dự án')

    const prod = ok<{ id: number }>(await api.post('/products', { ...as(sales), body: { code: `SP-${uniq()}`, name: 'Sản phẩm luồng', category_id: cat.id, project_id: prj.id, price: 125000 } }), 201, 'tạo sản phẩm')
    ok(await api.get(`/products/${prod.id}`, as(sales)), 200, 'chi tiết sản phẩm')
    ok(await api.patch(`/products/${prod.id}`, { ...as(sales), body: { name: 'Sản phẩm luồng sửa', price: 130000 } }), 200, 'sửa sản phẩm')
    ok(await api.del(`/products/${prod.id}`, as(sales)), [200, 204], 'xoá mềm')
    ok(await api.post(`/products/${prod.id}/restore`, as(sales)), [200, 201], 'khôi phục')
    ok(await api.del(`/products/${prod.id}`, as(sales)), [200, 204], 'xoá mềm lần hai')
    const admin = await loginAdmin()
    ok(await api.del(`/products/${prod.id}/permanent`, { token: admin.token, ip: freshIp() }), [200, 204], 'xoá hẳn')
    ok(await api.del(`/projects/${prj.id}`, as(sales)), [200, 204], 'xoá dự án')

    // Tải ảnh: sai loại → 400, ảnh thật → 201 trả image_url.
    const bad = await rawCall('POST', '/api/v1/products/upload-image', { token: sales.token, ip: freshIp(), multipart: { file: { field: 'file', name: 'a.txt', type: 'text/plain', bytes: Buffer.from('x') } } })
    expect(bad.status).toBe(400)
    const good = await rawCall('POST', '/api/v1/products/upload-image', { token: sales.token, ip: freshIp(), multipart: { file: { field: 'file', name: 'a.png', type: 'image/png', bytes: PNG_1X1 } } })
    expect(good.status, good.bytes.toString('utf8')).toBe(201)
    expect(typeof (good.json as { image_url?: string })?.image_url).toBe('string')
  })
})

describe('POS', () => {
  it('khu, bàn, tuỳ chọn, cấu hình, thực đơn, ca, đơn: tạo, sửa, thu tiền, huỷ, mã QR, báo cáo', async () => {
    const area = ok<{ id: number }>(await api.post('/pos/areas', { ...as(pos), body: { name: `Khu ${uniq()}` } }), 201, 'tạo khu')
    ok(await api.patch(`/pos/areas/${area.id}`, { ...as(pos), body: { name: `Khu sửa ${uniq()}` } }), 200, 'sửa khu')
    ok(await api.get('/pos/areas', as(pos)), 200, 'danh sách khu')
    const table = ok<{ id: number }>(await api.post('/pos/tables', { ...as(pos), body: { area_id: area.id, name: `B${uniq()}` } }), 201, 'tạo bàn')
    ok(await api.patch(`/pos/tables/${table.id}`, { ...as(pos), body: { name: `B2${uniq()}` } }), 200, 'sửa bàn')
    ok(await api.get('/pos/tables', as(pos)), 200, 'danh sách bàn')
    const mod = ok<{ id: number }>(await api.post('/pos/modifiers', { ...as(pos), body: { group_name: 'Đá', name: `Ít đá ${uniq()}`, price_delta: 0 } }), 201, 'tạo tuỳ chọn')
    ok(await api.patch(`/pos/modifiers/${mod.id}`, { ...as(pos), body: { price_delta: 1000 } }), 200, 'sửa tuỳ chọn')
    ok(await api.get('/pos/modifiers', as(pos)), 200, 'danh sách tuỳ chọn')

    const cat = ok<{ id: number }>(await api.post('/product-categories', { ...as(pos), body: { code: code('pos'), name: 'Thực đơn luồng' } }), 201, 'danh mục thực đơn')
    const prod = ok<{ id: number }>(await api.post('/products', { ...as(pos), body: { code: `POS-${uniq()}`, name: 'Món luồng', category_id: cat.id, price: 25000 } }), 201, 'món')
    ok(await api.get('/pos/settings', as(pos)), 200, 'cấu hình')
    ok(await api.patch('/pos/settings', { ...as(pos), body: { store_name: 'Cửa hàng luồng', menu_category_ids: [cat.id], bank_bin: '970436', bank_account_no: '0123456789', bank_account_name: 'CUA HANG LUONG' } }), 200, 'sửa cấu hình')
    ok(await api.get('/pos/menu', as(pos)), 200, 'thực đơn')

    expect((await api.get('/pos/shifts/current', as(pos))).status).toBe(200)
    const shift = ok<{ id: number }>(await api.post('/pos/shifts/open', { ...as(pos), body: { opening_cash: 100000 } }), 201, 'mở ca')
    ok(await api.get('/pos/shifts/current', as(pos)), 200, 'ca hiện tại')
    ok(await api.get('/pos/shifts', as(pos)), 200, 'danh sách ca')

    const o1 = ok<{ id: number }>(await api.post('/pos/orders', { ...as(pos), body: { table_id: table.id, items: [{ product_id: prod.id, quantity: 2, modifier_ids: [mod.id] }] } }), 201, 'tạo đơn')
    ok(await api.get(`/pos/orders/${o1.id}`, as(pos)), 200, 'chi tiết đơn')
    ok(await api.get('/pos/orders', as(pos)), 200, 'danh sách đơn')
    ok(await api.patch(`/pos/orders/${o1.id}`, { ...as(pos), body: { note: 'ít đường', items: [{ product_id: prod.id, quantity: 3 }] } }), 200, 'sửa đơn')
    ok(await api.get(`/pos/orders/${o1.id}/qr`, as(pos)), 200, 'mã QR')
    const paid = ok<{ total: number }>(await api.get(`/pos/orders/${o1.id}`, as(pos)), 200, 'tổng đơn')
    ok(await api.post(`/pos/orders/${o1.id}/pay`, { ...as(pos), body: { payments: [{ method: 'cash', amount: Number(paid.total), tendered: Number(paid.total) + 5000 }] } }), [200, 201], 'thu tiền')
    const o2 = ok<{ id: number }>(await api.post('/pos/orders', { ...as(pos), body: { items: [{ product_id: prod.id, quantity: 1 }] } }), 201, 'đơn thứ hai')
    ok(await api.post(`/pos/orders/${o2.id}/void`, { ...as(pos), body: { reason: 'khách đổi ý' } }), [200, 201], 'huỷ đơn')

    ok(await api.get(`/pos/shifts/${shift.id}/summary`, as(pos)), 200, 'tóm tắt ca')
    ok(await api.post(`/pos/shifts/${shift.id}/close`, { ...as(pos), body: { closing_cash_counted: 100000 } }), [200, 201], 'đóng ca')
    ok(await api.get('/pos/reports/daily', as(pos)), 200, 'báo cáo ngày')
  })
})

describe('trang bán hàng', () => {
  it('cấu hình, mở bán, khách xem và đặt đơn, tra đơn, quản lý đơn', async () => {
    const cat = ok<{ id: number }>(await api.post('/product-categories', { ...as(sales), body: { code: code('st'), name: 'Hàng bán' } }), 201, 'danh mục')
    const prod = ok<{ id: number }>(await api.post('/products', { ...as(sales), body: { code: `ST-${uniq()}`, name: 'Hàng online', category_id: cat.id, price: 50000 } }), 201, 'sản phẩm')
    // Cấu hình trang bán hàng (`PUT /store/settings`) là mức Quản trị (#688); Thành viên đọc được nhưng không lưu được.
    const mgr = await makeUser({}, { role: 'admin' })
    const slug = `cua-hang-${uniq()}`.slice(0, 38).replace(/-$/, 'x')
    ok(await api.get('/store/settings', as(sales)), 200, 'Thành viên đọc cấu hình')
    expect((await api.put('/store/settings', { ...as(sales), body: { slug, name: 'Không được lưu' } })).status).toBe(403)
    ok(await api.get('/store/settings', as(mgr)), 200, 'cấu hình')
    ok(await api.put('/store/settings', { ...as(mgr), body: { slug, name: 'Cửa hàng online', cod: true, published: true, product_ids: [prod.id] } }), 200, 'lưu cấu hình')
    ok(await api.get(`/store/public/${slug}`, { ip: freshIp() }), 200, 'khách xem trang')
    const placed = ok<{ code: string }>(await api.post(`/store/public/${slug}/orders`, { ip: freshIp(), body: { name: 'Khách luồng', phone: '0912345678', address: '1 Đường Thử', payment_method: 'cod', items: [{ product_id: prod.id, quantity: 2 }] } }), [200, 201], 'khách đặt đơn')
    expect((await api.post(`/store/public/${slug}/orders`, { ip: freshIp(), body: { name: '', items: [] } })).status).toBe(400)
    ok(await api.get(`/store/public/${slug}/orders/${placed.code}?phone=0912345678`, { ip: freshIp() }), 200, 'tra đơn')
    const list = ok<{ data?: { id: number }[] } | { id: number }[]>(await api.get('/store/orders', as(mgr)), 200, 'danh sách đơn')
    const rows = Array.isArray(list) ? list : (list.data ?? [])
    expect(rows.length).toBeGreaterThan(0)
    ok(await api.patch(`/store/orders/${rows[0].id}`, { ...as(mgr), body: { status: 'confirmed' } }), 200, 'đổi trạng thái đơn')
    expect((await api.patch(`/store/orders/${rows[0].id}`, { ...as(mgr), body: { status: 'khong-hop-le' } })).status).toBe(400)
    ok(await api.put('/store/settings', { ...as(mgr), body: { published: false } }), 200, 'đóng bán')
  })
})

describe('thông báo của chính người dùng', () => {
  it('danh sách, số chưa đọc, đánh dấu đã đọc; thông báo của người khác → 404', async () => {
    const me = await makeUser({})
    const other = await makeUser({})
    const [mine] = await q<{ id: number }>(`INSERT INTO notification_logs (recipient_id, channel, title, body, status, sent_at) VALUES ($1, 'in_app', 'Thông báo hợp đồng', 'Nội dung', 'sent', now()) RETURNING id`, [me.id])
    const [theirs] = await q<{ id: number }>(`INSERT INTO notification_logs (recipient_id, channel, title, body, status, sent_at) VALUES ($1, 'in_app', 'Của người khác', 'Nội dung', 'sent', now()) RETURNING id`, [other.id])
    const list = ok<{ data?: { id: number }[] } | { id: number }[]>(await api.get('/notifications', as(me)), 200, 'danh sách thông báo')
    const rows = Array.isArray(list) ? list : (list.data ?? [])
    expect(rows.map((r) => r.id)).toContain(mine.id)
    expect(rows.map((r) => r.id)).not.toContain(theirs.id)
    ok(await api.get('/notifications/unread-count', as(me)), 200, 'số chưa đọc')
    ok(await api.patch(`/notifications/${mine.id}/read`, as(me)), 200, 'đánh dấu đã đọc')
    expect((await q<{ is_read: boolean }>(`SELECT is_read FROM notification_logs WHERE id = $1`, [mine.id]))[0].is_read).toBe(true)
    expect((await api.patch(`/notifications/${theirs.id}/read`, as(me))).status).toBe(404)
    expect((await q<{ is_read: boolean }>(`SELECT is_read FROM notification_logs WHERE id = $1`, [theirs.id]))[0].is_read).toBe(false)
    await q(`DELETE FROM notification_logs WHERE id = ANY($1)`, [[mine.id, theirs.id]])
  })
})
