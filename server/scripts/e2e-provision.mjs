#!/usr/bin/env node
// W04: tạo thêm 2 tài khoản thử (Quản trị viên, Thành viên) trên DB tạm để đủ vai trò cho Playwright (seed --sample chỉ có admin/lead/sale).
// Mô hình 3 vai trò của tổ chức (owner/admin/member): người dùng mới mặc định là member; Quản trị viên được nâng bằng PATCH /org/members/:uid.
// Dùng: node e2e-provision.mjs <baseUrl> <adminEmail> <adminPassword> <matKhauChung>
const [base, email, password, shared] = process.argv.slice(2)
const call = async (method, path, body, token) => {
  const r = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${await r.text()}`)
  return r.json()
}
const { access_token: t } = await call('POST', '/auth/login', { email, password })
const make = async (role, userEmail, fullName) => {
  const user = await call('POST', '/users', { email: userEmail, full_name: fullName, password: shared }, t)
  if (role !== 'member') await call('PATCH', `/org/members/${user.id}`, { role }, t)
}
await make('admin', 'quantri@demo.local', 'Quản trị viên thử')
await make('member', 'thanhvien@demo.local', 'Thành viên thử')
console.log('provisioned')
