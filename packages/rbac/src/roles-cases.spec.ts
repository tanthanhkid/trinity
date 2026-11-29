/**
 * Bảng ca dùng chung TS ↔ Rust: `server/contracts/cases/rbac.json`. Phía TS là chuẩn: spec này tính lại mọi ca bằng
 * `roles.ts` rồi so với bảng; Rust chạy cùng đầu vào ở `server/crates/trinity-rbac`.
 * Sinh lại sau khi đổi luật: `UPDATE_RBAC_CASES=1 npx jest roles-cases` (trong packages/rbac).
 */
import * as fs from 'fs'
import * as path from 'path'
import { ORG_ROLES, RouteAccess, grantsForRole, roleAllows, roleFlags } from './roles'

const FILE = path.resolve(__dirname, '../../../server/contracts/cases/rbac.json')
const ACCESSES: RouteAccess[] = ['public', 'member', 'admin', 'owner']

type Table = Record<string, unknown[]>

function compute(): Table {
  const allows = ORG_ROLES.flatMap((role) => ACCESSES.map((access) => ({ role, access, out: roleAllows(role, access) })))
  const flags = ORG_ROLES.map((role) => ({ role, out: roleFlags(role) }))
  return { allows, flags }
}

describe('bảng ca dùng chung TS ↔ Rust (server/contracts/cases/rbac.json)', () => {
  const fresh = compute()
  if (process.env.UPDATE_RBAC_CASES === '1') fs.writeFileSync(FILE, `${JSON.stringify(fresh, null, 1)}\n`)
  const table = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Table
  for (const key of Object.keys(fresh)) {
    it(`${key} khớp bản TS`, () => {
      expect(table[key]).toEqual(JSON.parse(JSON.stringify(fresh[key])))
    })
  }
})

describe('grantsForRole', () => {
  it('owner/admin có mọi khoá', () => {
    expect(grantsForRole('admin')['roles.manage']).toBe(true)
    expect(grantsForRole('owner')['contacts.export']).toBe(true)
  })
  it('member không có khoá của Admin nhưng có khoá nghiệp vụ', () => {
    const g = grantsForRole('member')
    expect(g['contacts.view']).toBe(true)
    expect(g['contacts.export']).toBeUndefined()
    expect(g['newsfeed.moderate']).toBeUndefined()
    expect(g['social.post']).toBe(true)
  })
  it('không rõ vai trò → không quyền', () => expect(grantsForRole(undefined)).toEqual({}))
})
