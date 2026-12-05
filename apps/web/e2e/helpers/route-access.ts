import fs from 'node:fs'
import path from 'node:path'
import type { RouteAccess } from '@trinity/rbac'

/**
 * Mức truy cập của route API ĐỌC TỪ `server/contracts/routes.json` (cột `access`, `trinity check-routes` giữ khớp bảng route Rust).
 * rbac-api lấy kỳ vọng ở đây thay vì tự khai — đổi mức của route ở máy chủ là test tự theo.
 */
const ROUTES_JSON = path.join(__dirname, '..', '..', '..', '..', 'server', 'contracts', 'routes.json')

interface RouteRow {
  method: string
  path: string
  access: string
  org_feature: string | null
}

let cache: RouteRow[] | null = null
function rows(): RouteRow[] {
  cache ??= (JSON.parse(fs.readFileSync(ROUTES_JSON, 'utf8')) as { routes: RouteRow[] }).routes
  return cache
}

/** `url` không gồm `/api/v1`, có thể kèm query (`/contacts?limit=1`). Không thấy route ⇒ ném lỗi rõ (route bị đổi/xoá). */
export function accessOf(method: string, url: string): RouteAccess {
  const p = `/api/v1${url.split('?')[0]}`
  const hit = rows().find((r) => r.method === method && r.path === p)
  if (!hit) throw new Error(`routes.json không có ${method} ${p} — route đã đổi? sửa danh sách probe trong rbac-api.spec.ts`)
  if (!['public', 'member', 'admin', 'owner'].includes(hit.access)) throw new Error(`${method} ${p}: access "${hit.access}" không phải route công ty`)
  return hit.access as RouteAccess
}
