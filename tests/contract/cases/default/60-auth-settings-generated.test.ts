import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb } from '../../lib/db.js'
import { type RouteRow } from '../../lib/coverage.js'
import { call, freshIp } from '../../lib/http.js'
import { adminCan, asKey, clusterRoutes, hasBody, isProtected, isRestricted, sweep } from '../../lib/sweeps.js'
import { makeUser, type U } from '../../lib/users.js'

afterAll(closeDb)

/**
 * C14a — ca SINH từ `server/contracts/routes.json` cho cụm `auth-settings` (`tests/contract/coverage-clusters.json`): mỗi route nhận
 * ca bị từ chối (401 không token; 403 thiếu quyền), đầu vào sai (id không phải số, thân sai) và không tồn tại (id lớn) từ chính
 * metadata của route, nên thêm route vào cụm là có ca ngay. Ca thành công cần dữ liệu thật: `61-auth-settings-flows.test.ts`.
 */
const routes = clusterRoutes('auth-settings')
const API = '/api/v1'
const withId = (r: RouteRow, id: string): string => r.path.replace(/:id/g, id)
/** Route POST không nhận thân (hành động theo id / phiên): không có "thân sai"; đầu vào sai của chúng là id không phải số. */
const NO_BODY = new Set(['POST /auth/logout', 'POST /api-keys/:id/rotate', 'POST /auth/invitations/:id/revoke'])
/** Thân hợp lệ tối thiểu cho route mà thân rỗng bị 400 trước khi tới bước tìm theo id (ca "id không tồn tại"). */
const MINIMAL_BODY: Record<string, unknown> = {
  'PATCH /users/:id/team': { team_id: 1 },
}
/** Thân sai riêng cho route không từ chối khoá lạ (mọi trường tuỳ chọn, hoặc kiểm id trước thân). */
const BAD_BODY: Record<string, unknown> = {
  'PATCH /auth/profile': { full_name: 'a' },
  'PATCH /users/:id': { email: 'khong-hop-le' },
  'PATCH /users/:id/reset-password': { password: 123 },
}

let power: U
let none: U
beforeAll(async () => {
  power = await makeUser({}, { role: 'admin' })
  none = await makeUser({})
})

describe('cụm auth-settings: ca sinh từ routes.json', () => {
  it('route cần đăng nhập, không token → 401', async () => {
    const list = routes.filter((r) => isProtected(r))
    // Ngưỡng hạ sau khi gỡ chấm công/lương (#686) và ma trận quyền (#688): chặn việc cụm bỗng rỗng, không đếm chính xác.
    expect(list.length).toBeGreaterThan(30)
    await sweep(list, [401], (r) => call(r.method, withId(r, '1'), { ip: freshIp(), body: hasBody(r) ? {} : undefined }))
  })

  it('route cần quyền, Thành viên ở route Quản trị/Chủ sở hữu → 403', async () => {
    const list = routes.filter((r) => isRestricted(r))
    await sweep(list, [403], (r) => call(r.method, withId(r, '1'), { token: none.token, ip: freshIp(), body: hasBody(r) ? {} : undefined }))
  })

  it('id không phải số (ParseIntPipe) → 400', async () => {
    const list = routes.filter((r) => r.param_pipes.some((p) => p.includes('ParseIntPipe')))
    expect(list.length).toBeGreaterThan(10)
    await sweep(list.filter(adminCan), [400], (r) => call(r.method, withId(r, 'abc'), { token: power.token, ip: freshIp(), body: hasBody(r) ? {} : undefined }))
  })

  it('thân sai (khoá lạ) → 400', async () => {
    const list = routes.filter((r) => hasBody(r) && !r.upload && r.access !== 'public' && !NO_BODY.has(asKey(r)))
    await sweep(list.filter(adminCan), [400], (r) => call(r.method, withId(r, '2147000000'), { token: power.token, ip: freshIp(), body: BAD_BODY[asKey(r)] ?? { khoa_la_khong_ton_tai: 1 } }))
  })

  it('id không tồn tại → 404', async () => {
    const list = routes.filter((r) => r.path.includes('/:id') && isProtected(r))
    await sweep(list.filter(adminCan), [404], (r) => call(r.method, withId(r, '2147000000'), { token: power.token, ip: freshIp(), body: hasBody(r) ? (MINIMAL_BODY[asKey(r)] ?? {}) : undefined }))
  })
})
