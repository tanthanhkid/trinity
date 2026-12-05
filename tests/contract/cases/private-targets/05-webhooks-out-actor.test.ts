import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, q, setMemberStatus } from '../../lib/db.js'
import { control } from '../../lib/http.js'
import { B, a, contactEvent, contactPayload, mk, mkEndpoint, n, pendingDelivery, resetWebhooks, startReceiver, st, tick, type Receiver } from '../../lib/webhooks.js'

afterAll(closeDb)

/** C12a, hồ sơ `private-targets`: chủ thể (người tạo) mất quyền hoặc đổi người sửa. `invalidateUsers` đổi thành xoá cache qua API điều khiển. */
let rx: Receiver
beforeAll(async () => {
  rx = await startReceiver()
})
afterAll(async () => {
  await rx.close()
  await resetWebhooks() // không để lại endpoint/delivery của ca cuối cho file sau
})
beforeEach(async () => {
  rx.seen.length = 0
  rx.status = 200
  await resetWebhooks()
})
const W = { 'integrations.webhooks': true } as const

describe('chủ thể (người tạo) mất quyền / đổi người sửa', () => {
  it('người tạo không còn là Admin → endpoint tự tắt, delivery chết, KHÔNG gửi gì', async () => {
    const u = await mk(W)
    const ep = await mkEndpoint(u.token, rx.url)
    await contactEvent(u.id)
    await q(`UPDATE org_members SET role = 'member' WHERE org_id = trinity_org_id() AND user_id = $1`, [u.id])
    await control.flushCache() // như môi trường thật: đổi quyền ⇒ rbac:invalidate
    await tick()
    expect(rx.seen).toHaveLength(0)
    const [row] = await q<{ is_active: boolean; disabled_reason: string }>(`SELECT is_active, disabled_reason FROM webhook_endpoints WHERE id = $1`, [ep.id])
    expect(row).toMatchObject({ is_active: false, disabled_reason: 'creator_unauthorized' })
  })

  it('người tạo bị khoá → ngừng gửi', async () => {
    const u = await mk(W)
    const ep = await mkEndpoint(u.token, rx.url)
    await contactEvent(u.id)
    await setMemberStatus(u.id, 'locked')
    await control.flushCache()
    await tick()
    expect(rx.seen).toHaveLength(0)
    expect((await q<{ is_active: boolean }>(`SELECT is_active FROM webhook_endpoints WHERE id = $1`, [ep.id]))[0].is_active).toBe(false)
  })

  it('Quản trị KHÁC đổi URL ⇒ chủ thể chuyển sang họ, delivery chờ (dựng cho URL cũ) bị huỷ; chủ thể mới bị hạ vai ⇒ ngừng gửi', async () => {
    const admin = await mk(W)
    const other = await mk(W)
    const ep = await mkEndpoint(admin.token, rx.url)
    // Delivery dựng cho URL cũ, chưa gửi: như `dispatcher.dispatchEvents()` đứng riêng ở e2e gốc.
    const e = await contactEvent(admin.id, { dispatched: true })
    await pendingDelivery(ep.id, e, contactPayload(admin.id))
    expect(await n(`SELECT count(*) AS n FROM webhook_deliveries WHERE status = 'pending'`)).toBe(1)

    await st(a(other.token).patch(`${B}/endpoints/${ep.id}`, { url: `${rx.url}?x=1` }), 200)
    const [row] = await q<{ created_by: number; url: string; events: string[] }>(`SELECT created_by, url, events FROM webhook_endpoints WHERE id = $1`, [ep.id])
    expect(row.created_by).toBe(other.id)
    expect(await n(`SELECT count(*) AS n FROM webhook_deliveries WHERE status = 'pending'`)).toBe(0) // huỷ
    await tick()
    expect(rx.seen).toHaveLength(0)

    // Gửi lại ĐÚNG url/sự kiện đang lưu (UI lưu cả form) bởi người khác → KHÔNG chuyển chủ thể.
    await st(a(admin.token).patch(`${B}/endpoints/${ep.id}`, { url: row.url, events: [...row.events].reverse() }), 200)
    expect(await n(`SELECT created_by AS n FROM webhook_endpoints WHERE id = $1`, [ep.id])).toBe(other.id)

    // Chủ thể (người đổi URL) bị hạ xuống Thành viên ⇒ endpoint ngừng gửi dù người tạo ban đầu vẫn là Quản trị.
    await q(`UPDATE org_members SET role = 'member' WHERE org_id = trinity_org_id() AND user_id = $1`, [other.id])
    await control.flushCache()
    await contactEvent(admin.id)
    await tick()
    expect(rx.seen).toHaveLength(0)
    expect((await q<{ is_active: boolean }>(`SELECT is_active FROM webhook_endpoints WHERE id = $1`, [ep.id]))[0].is_active).toBe(false)
  })

  it('Quản trị khác đổi SỰ KIỆN / tạo lại SECRET / đổi tên ⇒ chủ thể KHÔNG đổi: người tạo bị hạ vai thì endpoint vẫn ngừng gửi', async () => {
    const admin = await mk(W)
    const creator = await mk(W)
    const ep = await mkEndpoint(creator.token, rx.url, { events: ['contact.created'] })
    await st(a(admin.token).patch(`${B}/endpoints/${ep.id}`, { events: ['contact.created', 'contact.updated', 'deal.won'] }), 200)
    await st(a(admin.token).post(`${B}/endpoints/${ep.id}/rotate-secret`), 200)
    await st(a(admin.token).patch(`${B}/endpoints/${ep.id}`, { name: 'admin đổi tên' }), 200)
    expect(await n(`SELECT created_by AS n FROM webhook_endpoints WHERE id = $1`, [ep.id])).toBe(creator.id)
    await q(`UPDATE org_members SET role = 'member' WHERE org_id = trinity_org_id() AND user_id = $1`, [creator.id])
    await control.flushCache()
    await contactEvent(admin.id)
    await tick()
    expect(rx.seen).toHaveLength(0)
  })
})
