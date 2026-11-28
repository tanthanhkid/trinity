import { seedUser, type SeededUser } from './db.js'
import { golden, snap, type Role } from './golden.js'
import { api, freshIp, type Res } from './http.js'
import { loginAdmin, loginSeeded } from './session.js'

/**
 * Golden của route đọc dữ liệu khách ghi cho 3 token (tên vai giữ cho khớp tên tệp golden): Admin, một thành viên thường (`leader`)
 * và `sale` (token của người dùng đang được thử trong ca). Mô hình 3 vai trò: mọi thành viên thấy dữ liệu và SĐT đầy đủ như nhau.
 */
let leader: SeededUser | null = null
let adminToken = ''
let leaderToken = ''

export async function threeRoleTokens(saleToken: string): Promise<[Role, string][]> {
  if (!adminToken) adminToken = (await loginAdmin()).token
  if (!leader) {
    leader = await seedUser({
      label: 'leader',
      role: 'member',
    })
    leaderToken = (await loginSeeded(leader)).token
  }
  return [
    ['admin', adminToken],
    ['leader', leaderToken],
    ['sale', saleToken],
  ]
}

/** GET `path` bằng cả 3 vai, ghi golden `<ca>.<vai>.json`; trả response của `sale` để ca khẳng định tiếp. */
export async function goldenThreeRoles(caseName: string, path: string, saleToken: string): Promise<Res> {
  let saleRes: Res | undefined
  for (const [role, token] of await threeRoleTokens(saleToken)) {
    const res = await api.get(path, { token, ip: freshIp() })
    golden(caseName, role, snap(res))
    if (role === 'sale') saleRes = res
  }
  return saleRes as Res
}
