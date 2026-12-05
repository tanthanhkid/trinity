import fs from 'node:fs'
import { test as setup, expect } from '@playwright/test'
import { ALL_ROLE_KEYS, AUTH_DIR, credentialsFor, missingEnvReason, storageStatePath } from './helpers/roles'
import { BOOTSTRAP_ENABLED, bootstrapOrg } from './helpers/bootstrap'

/**
 * Đăng nhập qua UI cho từng role, lưu `storageState` vào `e2e/.auth/` (gitignore —
 * chứa token). Role thiếu env → skip có lý do; spec phụ thuộc sẽ tự skip role đó.
 */
fs.mkdirSync(AUTH_DIR, { recursive: true })

// Chạy TRƯỚC các lần đăng nhập UI (cùng file ⇒ tuần tự): bootstrap đăng nhập API bằng ADMIN, đăng nhập UI sau nên không bị đá phiên.
setup('chuẩn bị tổ chức thử (E2E_BOOTSTRAP=1, chỉ DB tạm)', async () => {
  setup.skip(!BOOTSTRAP_ENABLED, 'E2E_BOOTSTRAP chưa bật — dùng nguyên trạng tổ chức')
  const log = await bootstrapOrg()
  console.log(`[bootstrap] ${log.length ? log.join('; ') : 'không cần làm gì'}`)
})

for (const role of ALL_ROLE_KEYS) {
  setup(`đăng nhập ${role}`, async ({ page }) => {
    const cred = credentialsFor(role)
    setup.skip(!cred, missingEnvReason(role))
    fs.rmSync(storageStatePath(role), { force: true })

    await page.goto('/login')
    // #675: bản cài đặt bật đăng nhập bằng email thì màn đầu là email + Google, mật khẩu là đường phụ.
    const passwordLink = page.getByRole('button', { name: 'Đăng nhập bằng mật khẩu' })
    await expect(page.locator('input[name="password"]').or(passwordLink)).toBeVisible()
    if (await passwordLink.isVisible()) await passwordLink.click()
    await page.waitForSelector('input[name="password"]')
    await page.fill('input[name="email"]', cred!.email)
    await page.fill('input[name="password"]', cred!.password)
    // Nút submit bị disable tới khi React hydrate xong (chống rò mật khẩu qua URL).
    const submit = page.locator('button[type="submit"]')
    await expect(submit).toBeEnabled()
    await submit.click()
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45_000 })
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('trinity_access_token')), { timeout: 15_000 })
      .toBeTruthy()
    await page.context().storageState({ path: storageStatePath(role) })
  })
}
