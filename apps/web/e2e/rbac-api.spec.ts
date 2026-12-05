import { test, expect, request as pwRequest } from '@playwright/test'
import { roleAllows } from '@trinity/rbac'
import { ROLES, ROLE_LABEL, hasRole, missingEnvReason } from './helpers/roles'
import { Api, BASE_URL, type MeResponse } from './helpers/api'
import { seeded } from './helpers/manifest'
import { accessOf } from './helpers/route-access'

/**
 * PHÂN QUYỀN QUA API theo ba vai trò (#688, `docs/thanh-vien.md`): mỗi route khai `access` member | admin | owner
 * (`server/contracts/routes.json`); vai thấp hơn ⇒ 403. Kỳ vọng = `roleAllows(me.role, access)` — vai trò lấy từ `/auth/me` của
 * CHÍNH phiên, mức truy cập lấy từ routes.json, không hardcode tài khoản nào được gì.
 *   - GET: được phép → 2xx, không → 403.
 *   - GHI không được phép → 403 (body rỗng: guard chạy trước validate). Được phép thì KHÔNG gửi (không ghi dữ liệu thật).
 *   - Không token → 401.
 *   - Không còn phạm vi own/team: mọi vai thấy cả bộ dữ liệu seed `E2E-` (khi có seed); id không tồn tại → 404.
 * Route của tính năng có công tắc hoặc của `/integrations/*` (404 khi máy chủ tắt) không đưa vào probe để kết quả không phụ thuộc
 * cấu hình môi trường.
 */
interface Probe {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  url: string
}

const READS: Probe[] = [
  // member
  { method: 'GET', url: '/auth/me' },
  { method: 'GET', url: '/settings/org-features' },
  { method: 'GET', url: '/newsfeed?limit=1' },
  { method: 'GET', url: '/contacts?limit=1' },
  { method: 'GET', url: '/deals?limit=1' },
  { method: 'GET', url: '/kanban/boards' },
  { method: 'GET', url: '/products' },
  { method: 'GET', url: '/projects' },
  { method: 'GET', url: '/users?limit=1' },
  { method: 'GET', url: '/org/members' },
  // admin
  { method: 'GET', url: '/api-keys' },
  { method: 'GET', url: '/org/invitations' },
  { method: 'GET', url: '/custom-objects' },
  { method: 'GET', url: '/templates' },
  { method: 'GET', url: '/settings/usage' },
  { method: 'GET', url: '/setup/wizard/config' },
  { method: 'GET', url: '/reports/custom/sources' },
]

const WRITES: Probe[] = [
  // admin
  { method: 'POST', url: '/users' },
  { method: 'POST', url: '/org/invitations' },
  { method: 'PATCH', url: '/org' },
  { method: 'PUT', url: '/settings/org-features' },
  { method: 'POST', url: '/settings/options' },
  { method: 'POST', url: '/api-keys' },
  { method: 'POST', url: '/custom-objects' },
  { method: 'POST', url: '/templates' },
  { method: 'PUT', url: '/setup/wizard/config' },
  { method: 'POST', url: '/setup/build' },
  // owner
  { method: 'POST', url: '/org/transfer-owner' },
]

for (const role of ROLES) {
  test.describe(`rbac-api · ${role} (${ROLE_LABEL[role]})`, () => {
    test.skip(!hasRole(role), missingEnvReason(role))
    let api: Api
    let me: MeResponse

    test.beforeAll(async () => {
      api = await Api.forRole(role)
      me = await api.me()
    })
    test.afterAll(async () => {
      await api?.dispose()
    })

    test('phiên có vai trò trong tổ chức; cờ isAdmin/isOwner khớp vai trò', async () => {
      expect(me.role, '/auth/me phải trả role (hoặc org.role)').not.toBeNull()
      expect(me.isAdmin).toBe(me.role === 'admin' || me.role === 'owner')
      expect(me.isOwner).toBe(me.role === 'owner')
    })

    test('GET theo vai trò: được phép → 2xx, không → 403', async () => {
      const bad: string[] = []
      for (const p of READS) {
        const access = accessOf(p.method, p.url)
        const ok = roleAllows(me.role!, access)
        const st = (await api.call(p.method, p.url)).status()
        if (ok && (st < 200 || st >= 300)) bad.push(`${p.url} (${access}): vai ${me.role} được phép nhưng HTTP ${st}`)
        if (!ok && st !== 403) bad.push(`${p.url} (${access}): vai ${me.role} KHÔNG được phép nhưng HTTP ${st} (phải 403)`)
      }
      expect(bad, bad.join('\n')).toEqual([])
    })

    test('GHI route Quản trị/Chủ sở hữu: vai thấp hơn → 403', async () => {
      const bad: string[] = []
      let sent = 0
      for (const p of WRITES) {
        const access = accessOf(p.method, p.url)
        // Được phép thì KHÔNG gửi (tránh ghi dữ liệu thật): nhánh này thuộc các flow ghi.
        if (roleAllows(me.role!, access)) continue
        sent++
        const st = (await api.call(p.method, p.url, {})).status()
        if (st !== 403) bad.push(`${p.method} ${p.url} (${access}): vai ${me.role} nhưng HTTP ${st} (phải 403)`)
      }
      test.skip(sent === 0, `Vai ${me.role} được phép mọi route ghi trong danh sách`)
      expect(bad, bad.join('\n')).toEqual([])
    })

    test('không token → 401 trên route nghiệp vụ', async () => {
      const anon = await pwRequest.newContext()
      const bad: string[] = []
      for (const p of READS.filter((r) => accessOf(r.method, r.url) !== 'public')) {
        const st = (await anon.get(`${BASE_URL}/api/v1${p.url}`)).status()
        if (st !== 401) bad.push(`${p.url} → HTTP ${st} (phải 401)`)
      }
      await anon.dispose()
      expect(bad, bad.join('\n')).toEqual([])
    })

    test('khách theo id không tồn tại → 404 (không 403, không 500)', async () => {
      const st = (await api.call('GET', '/contacts/2147483000')).status()
      expect(st).toBe(404)
    })

    test('dữ liệu seed E2E- (khách, deal, thẻ Kanban): mọi vai thấy đủ, không còn phạm vi own/team', async () => {
      const contacts = seeded('contact')
      test.skip(contacts.length === 0, 'Chưa có dữ liệu seed (cần E2E_ALLOW_WRITE=1)')
      const bad: string[] = []
      const r = await api.get<{ data: { id: number }[] }>('/contacts?limit=200&search=E2E-')
      const seen = new Set(r.data.map((c) => c.id))
      for (const e of contacts) if (!seen.has(Number(e.id))) bad.push(`khách #${e.id} (${e.label}) không thấy`)
      const deals = seeded('deal')
      if (deals.length) {
        const d = await api.get<{ data: { id: number }[] }>('/deals?limit=100')
        const ds = new Set(d.data.map((x) => x.id))
        for (const e of deals) if (!ds.has(Number(e.id))) bad.push(`deal #${e.id} không thấy`)
      }
      const board = seeded('kanban-board')[0]
      const cards = seeded('kanban-card')
      if (board && cards.length) {
        const k = await api.get<{ cards: { id: number }[] }>(`/kanban/cards?board_id=${board.id}&limit=100`)
        const ks = new Set(k.cards.map((c) => c.id))
        for (const e of cards) if (!ks.has(Number(e.id))) bad.push(`thẻ #${e.id} không thấy`)
      }
      expect(bad, `Vai ${me.role}: ${bad.join('\n')}`).toEqual([])
    })
  })
}
