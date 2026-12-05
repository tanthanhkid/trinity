import { test, expect, type Page } from '@playwright/test'
import { can, isOrgFeatureOn, type OrgFeatures, type Permission } from '@trinity/rbac'
import { ROLES, ROLE_LABEL, hasRole, missingEnvReason, storageStatePath } from './helpers/roles'
import { Api, type MeResponse } from './helpers/api'
import { ROUTES, featureOfRoute, featureOn, needAllows, parseFeatures } from './helpers/routes'
import { readReportTabs, readSettingsTabs } from './helpers/app-config'
import { menuItems } from '@/components/nav-config'
import { withExtraMenuItems } from '@/components/app-shell/menu-extra'
import { isChildVisible, isItemVisible } from '@/components/nav-visibility'

/**
 * PHÂN QUYỀN GIAO DIỆN (read-only) theo ba vai trò (#688, `docs/thanh-vien.md`). Kỳ vọng tính từ VAI TRÒ của chính phiên
 * (`/auth/me` → `role`, quyền giao diện = `grantsForRole(role)` như web) + cấu hình menu/tab của app → không hardcode tài khoản
 * nào có gì. Ý chính: Thành viên không thấy chỗ chỉ Quản trị/Chủ sở hữu; mở thẳng đường dẫn mục đó thì thấy «Chỉ Quản trị viên…».
 */

/** Câu của `<AdminRequired />` (lib/rbac/use-org-role.tsx). */
const ADMIN_REQUIRED_TEXT = /Chỉ Quản trị viên chỉnh được mục này/

async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => undefined)
  await page.waitForTimeout(500)
}

/** Menu kỳ vọng: cùng pipeline với `ShellSidebar` (extra → removed → lọc quyền). */
function expectedMenu(me: MeResponse, features: OrgFeatures) {
  const base = withExtraMenuItems(menuItems)
  const visibleHrefs = new Set<string>()
  const hiddenHrefs = new Set<string>()
  const add = (href: string | undefined, ok: boolean) => {
    if (!href || /^https?:/.test(href)) return
    ;(ok ? visibleHrefs : hiddenHrefs).add(href)
  }
  for (const item of base) {
    const itemOk = isItemVisible(item, me.permissions, features)
    if (item.children) {
      for (const c of item.children) add(c.href, itemOk && isChildVisible(c, me.permissions))
    } else add(item.href, itemOk)
  }
  // href vừa visible vừa hidden (do 2 mục khác nhau cùng trỏ 1 đích) → coi là visible
  for (const h of visibleHrefs) hiddenHrefs.delete(h)
  return { visibleHrefs, hiddenHrefs }
}

interface Action {
  where: string
  /** quyền cần để THẤY nút */
  perm: Permission
  name: string
  kind?: 'button' | 'link'
  /** trang cần quyền này để vào (nếu role không vào được trang thì bỏ qua) */
  pageNeed?: Permission
}

const ACTIONS: Action[] = [
  { where: '/contacts', perm: 'contacts.create', name: 'Thêm khách', pageNeed: 'contacts.view' },
  { where: '/contacts', perm: 'contacts.export', name: 'Xuất Excel', pageNeed: 'contacts.view' },
  { where: '/products', perm: 'products.manage', name: 'Thêm sản phẩm', pageNeed: 'products.view' },
  { where: '/products', perm: 'products.manage', name: 'Quản lý danh mục', pageNeed: 'products.view' },
  { where: '/kanban', perm: 'kanban.boards', name: 'Cấu hình board', kind: 'link', pageNeed: 'kanban.view' },
  // Desktop: thanh mời viết (post-composer.tsx) — «Đăng bài» chỉ có sau khi mở khung soạn.
  { where: '/newsfeed', perm: 'newsfeed.post', name: 'Viết gì đó cho cả công ty' },
  { where: '/settings?tab=members', perm: 'users.manage', name: 'Mời thành viên', pageNeed: 'users.view' },
]

for (const role of ROLES) {
  test.describe(`rbac-ui · ${role} (${ROLE_LABEL[role]})`, () => {
    test.skip(!hasRole(role), missingEnvReason(role))
    test.use({ storageState: storageStatePath(role) })

    let me: MeResponse
    let features: OrgFeatures
    let api: Api
    test.beforeAll(async () => {
      if (!hasRole(role)) return
      api = await Api.forRole(role)
      me = await api.me()
      features = parseFeatures(await api.get('/settings/org-features').catch(() => ({})))
    })
    test.afterAll(async () => {
      await api?.dispose()
    })

    test('menu sidebar khớp vai trò của phiên', async ({ page }) => {
      await page.goto('/dashboard')
      await settle(page)
      const { visibleHrefs, hiddenHrefs } = expectedMenu(me, features)
      // Nhóm thu gọn («Phân hệ khác») chỉ ẩn bằng class — link vẫn trong DOM nên không cần bấm mở.
      const links = await page
        .locator('[data-sidebar="sidebar"] a[href], aside a[href]')
        .evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))
      const present = new Set(links)
      const missing = [...visibleHrefs].filter((h) => !present.has(h))
      const leaked = [...hiddenHrefs].filter((h) => present.has(h))
      expect.soft(missing, `Menu THIẾU mục role ${role} có quyền`).toEqual([])
      expect.soft(leaked, `Menu LỘ mục role ${role} không có quyền`).toEqual([])
    })

    for (const a of ACTIONS) {
      test(`nút "${a.name}" @ ${a.where} ↔ ${a.perm}`, async ({ page }) => {
        test.skip(a.pageNeed !== undefined && !can(me.permissions, a.pageNeed), `Role không vào được trang (${a.pageNeed})`)
        const feature = featureOfRoute(a.where.split('?')[0])
        test.skip(!featureOn(features, feature), `Tính năng ${feature} đang tắt — trang hiện màn "đang tắt", không có nút`)
        await page.goto(a.where)
        await settle(page)
        const scope = page.locator('main')
        const loc =
          a.kind === 'link'
            ? scope.getByRole('link', { name: a.name })
            : scope.getByRole('button', { name: a.name, exact: false })
        const should = can(me.permissions, a.perm)
        if (should) await expect(loc.first(), `Role có ${a.perm} nhưng thiếu nút "${a.name}"`).toBeVisible()
        else await expect(loc, `Role KHÔNG có ${a.perm} nhưng vẫn thấy nút "${a.name}"`).toHaveCount(0)
      })
    }

    test('nút Chuyển/Sửa khách trong chi tiết khách ↔ contacts.transfer / contacts.update', async ({ page }) => {
      test.skip(!can(me.permissions, 'contacts.view'), 'Không có contacts.view')
      const r = await api.get<{ data?: { id: number }[] }>('/contacts?limit=1')
      const id = r.data?.[0]?.id
      test.skip(!id, 'Không có khách trong phạm vi')
      await page.goto(`/contacts/${id}`)
      await settle(page)
      const transfer = page.getByRole('button', { name: 'Chuyển khách hàng' })
      if (can(me.permissions, 'contacts.transfer')) await expect(transfer.first()).toBeVisible()
      else await expect(transfer).toHaveCount(0)
      const edit = page.getByRole('button', { name: 'Chỉnh sửa' })
      if (can(me.permissions, 'contacts.update')) await expect(edit.first()).toBeVisible()
      else await expect(edit).toHaveCount(0)
    })

    test('Cài đặt: danh sách tab theo vai trò (mục Quản trị ẩn với Thành viên)', async ({ page }) => {
      await page.goto('/settings')
      await settle(page)
      const texts = await page.locator('main button').evaluateAll((bs) => bs.map((b) => (b.textContent ?? '').trim()))
      for (const t of readSettingsTabs()) {
        const ok = !t.hidden && (!t.adminOnly || me.isAdmin) && (!t.feature || isOrgFeatureOn(features, t.feature))
        const shown = texts.some((x) => x.startsWith(t.label + t.description.slice(0, 20)))
        expect.soft(shown, `Tab "${t.label}" (${t.adminOnly ? 'chỉ Quản trị' : 'mở cho mọi người'}): ${ok ? 'phải HIỆN' : 'phải ẨN'} với vai ${me.role}`).toBe(ok)
      }
    })

    test('Báo cáo: không hiện tab thiếu quyền', async ({ page }) => {
      test.skip(!needAllows(me.permissions, ROUTES.find((r) => r.path === '/reports')!.need), 'Role không vào được Báo cáo')
      await page.goto('/reports')
      await settle(page)
      const texts = await page.locator('main button, main [role=tab]').evaluateAll((bs) => bs.map((b) => (b.textContent ?? '').trim()))
      const reportOk = (t: ReturnType<typeof readReportTabs>[number]) => (t.permission ? can(me.permissions, t.permission) : (t.anyOf ?? []).some((p) => can(me.permissions, p)))
      const allowedLabels = new Set(readReportTabs().filter(reportOk).map((t) => t.label))
      for (const t of readReportTabs()) {
        if (allowedLabels.has(t.label)) continue
        expect.soft(texts.includes(t.label), `Tab báo cáo "${t.label}" (${t.permission ?? t.anyOf?.join('|')}) hiện dù thiếu quyền`).toBe(false)
      }
    })

    test('mở thẳng mục Cài đặt chỉ Quản trị: Thành viên thấy «Chỉ Quản trị viên…», Quản trị thấy nội dung', async ({ page }) => {
      const tabs = readSettingsTabs().filter((t) => t.adminOnly && !t.hidden && (!t.feature || isOrgFeatureOn(features, t.feature)))
      expect(tabs.length, 'settings/page.tsx không còn tab access "admin" nào?').toBeGreaterThan(0)
      const bad: string[] = []
      for (const t of tabs) {
        await page.goto(`/settings?tab=${t.value}`, { waitUntil: 'domcontentloaded' })
        if (!me.isAdmin) await page.getByText(ADMIN_REQUIRED_TEXT).first().waitFor({ timeout: 15_000 }).catch(() => undefined)
        else await settle(page)
        const blocked = (await page.getByText(ADMIN_REQUIRED_TEXT).count()) > 0
        if (!me.isAdmin && !blocked) bad.push(`?tab=${t.value}: Thành viên không thấy «Chỉ Quản trị viên chỉnh được mục này»`)
        if (me.isAdmin && blocked) bad.push(`?tab=${t.value}: vai ${me.role} vẫn bị chặn «Chỉ Quản trị viên…»`)
      }
      expect(bad, bad.join('\n')).toEqual([])
    })

    test('dữ liệu khách: UI = API cùng phiên; mọi vai thấy cùng tập khách (không còn phạm vi own/team)', async ({ page }) => {
      test.skip(!can(me.permissions, 'contacts.view'), 'Không có contacts.view')
      test.skip(!featureOn(features, 'contacts'), 'Tính năng contacts đang tắt')
      type Page200 = { data: { id: number }[]; meta?: { next_cursor: string | null } }
      const res = await api.get<Page200>('/contacts?limit=200')
      const rows = res.data
      if (role !== 'ADMIN' && hasRole('ADMIN')) {
        const seed = await Api.forRole('ADMIN')
        const all = await seed.get<Page200>('/contacts?limit=200')
        await seed.dispose()
        if (!res.meta?.next_cursor && !all.meta?.next_cursor) {
          const mine = new Set(rows.map((c) => c.id))
          const missing = all.data.map((c) => c.id).filter((id) => !mine.has(id))
          expect(missing, `Vai ${me.role} thiếu khách mà tài khoản seed thấy (phải thấy cả tổ chức)`).toEqual([])
        }
      }
      await page.goto('/contacts')
      await settle(page)
      const head = (await page.locator('main h1').first().innerText()).replace(/\s+/g, ' ')
      const m = head.match(/(\d[\d.]*)\s+khách hàng/)
      if (m && !res.meta?.next_cursor) {
        expect(Number(m[1].replace(/\./g, '')), `UI báo ${m[1]} khách ≠ API ${rows.length}`).toBe(rows.length)
      }
    })
  })
}
