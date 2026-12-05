import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { closeDb, q, setMemberStatus } from '../../lib/db.js'
import { S, resetInbound, seedInboundFixtures, setupSource, type InboundFixtures } from '../../lib/inbound.js'
import { a, mk, st, type Body } from '../../lib/webhooks.js'

afterAll(closeDb)
let fx: InboundFixtures
beforeAll(async () => {
  fx = await seedInboundFixtures()
})
beforeEach(resetInbound)

/**
 * C12b, từ `apps/monolith/test/rbac/webhooks-in.e2e-spec.ts` (nhóm "quản trị nguồn", 6 ca). Hồ sơ `default` (cờ webhook bật, có khoá mã hoá).
 * Phần e2e gốc xoá `INTEGRATIONS_WEBHOOKS_ENABLED` / `INTEGRATIONS_SECRET_KEY` giữa ca nằm ở `integrations-off/`, `no-secret-key/`, `bad-secret-key/`.
 * Ba vai trò (#688): mọi route nguồn webhook vào mức Quản trị; người nhận mặc định là thành viên đang hoạt động bất kỳ (không còn phạm vi chuyển khách).
 */
describe('quản trị nguồn webhook vào: quyền, khoá, ràng buộc', () => {
  it('Thành viên → 403 mọi route (cờ tắt → 404 ở hồ sơ integrations-off)', async () => {
    const nobody = await mk({ 'contacts.create': true })
    await st(a(nobody.token).get(S), 403)
    await st(a(nobody.token).post(S, {}), 403)
    await st(a(nobody.token).get(`${S}/1`), 403)
    await st(a(nobody.token).patch(`${S}/1`, {}), 403)
    await st(a(nobody.token).post(`${S}/1/rotate-token`), 403)
    await st(a(nobody.token).del(`${S}/1`), 403)
  })

  it('Quản trị: xem, tạo, sửa, tạo lại token, xoá; Thành viên không đụng được nguồn đã có (403, nguồn giữ nguyên)', async () => {
    const { src } = await setupSource(fx)
    const member = await mk({})
    await st(a(member.token).patch(`${S}/${src.id}`, { name: 'y' }), 403)
    await st(a(member.token).del(`${S}/${src.id}`), 403)
    const admin = await mk({ 'integrations.webhooks': true })
    await st(a(admin.token).get(S), 200)
    await st(a(admin.token).get(`${S}/${src.id}`), 200)
    await st(a(admin.token).post(S, { name: 'x', default_assignee_id: member.id, contact_source_id: fx.srcOpt }), 201)
    await st(a(admin.token).patch(`${S}/${src.id}`, { name: 'y' }), 200)
    await st(a(admin.token).post(`${S}/${src.id}/rotate-token`), 200)
    await st(a(admin.token).del(`${S}/${src.id}`), 200)
  })

  it('ràng buộc: người nhận phải là thành viên đang hoạt động; nguồn khách/dự án phải hợp lệ; DTO sai → 400', async () => {
    const sale = await mk({})
    const locked = await mk({})
    await setMemberStatus(locked.id, 'locked')
    const mgr = await mk({ 'integrations.webhooks': true })
    const body = { name: 'x', default_assignee_id: sale.id, contact_source_id: fx.srcOpt }
    const post = (over: Record<string, unknown>) => a(mgr.token).post(S, { ...body, ...over })
    await st(a(mgr.token).post(S, body), 201) // Thành viên khác đang hoạt động: được
    await st(post({ default_assignee_id: mgr.id }), 201) // chính mình cũng được
    await st(post({ default_assignee_id: locked.id }), 400)
    await st(post({ default_assignee_id: 99999999 }), 400)
    await st(post({ default_assignee_id: mgr.id, contact_source_id: 99999999 }), 400)
    await st(post({ default_assignee_id: mgr.id, project_id: 99999999 }), 400)
    await st(post({ default_assignee_id: mgr.id, name: '' }), 400)
    await st(post({ default_assignee_id: mgr.id, hack: 1 }), 400)
  })

  it('token + signing secret chỉ trả khi tạo/tạo lại; DB chỉ lưu hash; list/get/audit KHÔNG lộ', async () => {
    const { boss, src } = await setupSource(fx, { signed: true })
    expect(src.token).toMatch(/^whk_/)
    expect(src.path).toBe(`/api/v1/hooks/in/${src.token}`)
    expect(src.signing_secret).toMatch(/^whsec_/)
    const [row] = await q<{ token_hash: string; signing_secret_enc: string }>(`SELECT token_hash, signing_secret_enc FROM webhook_inbound_sources WHERE id = $1`, [src.id])
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(row)).not.toContain(src.token)
    expect(row.signing_secret_enc).not.toContain(src.signing_secret as string)
    const list = await st(a(boss.token).get(S), 200)
    const get = await st(a(boss.token).get(`${S}/${src.id}`), 200)
    for (const b of [list.body, get.body]) {
      const j = JSON.stringify(b)
      for (const leak of [src.token, src.signing_secret as string, row.token_hash, row.signing_secret_enc, 'token_hash', 'signing_secret_enc']) expect(j).not.toContain(leak)
    }
    expect(get.body).toMatchObject({ signed: true, token_prefix: src.token.slice(0, 12), is_active: true })
    const rot = await st(a(boss.token).post(`${S}/${src.id}/rotate-token`), 200)
    expect((rot.body as Body).token).not.toBe(src.token)
    const audits = JSON.stringify(await q(`SELECT * FROM integration_audit_logs`))
    for (const leak of [src.token, (rot.body as Body).token, src.signing_secret as string]) expect(audits).not.toContain(leak)
    expect(audits).toContain('source.created')
    expect(audits).toContain('source.token_rotated')
  })

  it('sửa: tên/người nhận/nguồn/tắt-bật; bật chữ ký trả secret MỘT lần, tắt thì bỏ; xoá nguồn xoá receipt', async () => {
    const { boss, src } = await setupSource(fx)
    const sale2 = await mk({})
    const up = await st(a(boss.token).patch(`${S}/${src.id}`, { name: 'Mới', default_assignee_id: sale2.id, contact_source_id: fx.srcOpt2, project_id: null, is_active: false }), 200)
    expect(up.body).toMatchObject({ name: 'Mới', default_assignee_id: sale2.id, contact_source_id: fx.srcOpt2, project_id: null, is_active: false, signed: false })
    const on = await st(a(boss.token).patch(`${S}/${src.id}`, { is_active: true, signed: true }), 200)
    expect((on.body as Body).signing_secret).toMatch(/^whsec_/)
    expect((await st(a(boss.token).get(`${S}/${src.id}`), 200)).body).not.toHaveProperty('signing_secret')
    const off = await st(a(boss.token).patch(`${S}/${src.id}`, { signed: false }), 200)
    expect((off.body as Body).signed).toBe(false)
    await q(`INSERT INTO webhook_inbound_receipts (source_id, external_id) VALUES ($1, 'x')`, [src.id])
    await st(a(boss.token).del(`${S}/${src.id}`), 200)
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM webhook_inbound_receipts`))[0].n)).toBe(0)
    await st(a(boss.token).get(`${S}/${src.id}`), 404)
  })

  it('Quản trị khác sửa được nguồn do người khác tạo (không còn phạm vi); Thành viên kể cả chỉ TẮT nguồn → 403', async () => {
    const { src } = await setupSource(fx)
    const member = await mk({})
    await st(a(member.token).patch(`${S}/${src.id}`, { is_active: false }), 403)
    expect((await q<{ is_active: boolean }>(`SELECT is_active FROM webhook_inbound_sources WHERE id = $1`, [src.id]))[0].is_active).toBe(true)
    const otherAdmin = await mk({ 'integrations.webhooks': true })
    await st(a(otherAdmin.token).post(`${S}/${src.id}/rotate-token`), 200)
    await st(a(otherAdmin.token).patch(`${S}/${src.id}`, { signed: true }), 200)
    await st(a(otherAdmin.token).patch(`${S}/${src.id}`, { name: 'đổi tên' }), 200)
    await st(a(otherAdmin.token).patch(`${S}/${src.id}`, { is_active: false }), 200)
    const [row] = await q<{ is_active: boolean }>(`SELECT is_active FROM webhook_inbound_sources WHERE id = $1`, [src.id])
    expect(row.is_active).toBe(false)
  })
})
