import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { hasRole, missingEnvReason, storageStatePath } from './helpers/roles'

/**
 * Bố cục ô soạn bài (SocialComposer) theo CHIỀU RỘNG KHUNG CHỨA, đo bằng số ở mọi chỗ nhúng:
 * - wizard bắt đầu, bước «Đăng bài đầu tiên» (khung hẹp ~600px kể cả trên màn 1440px);
 * - màn soạn riêng `/marketing/noi-dung/soan` (phủ toàn màn dưới 1024px).
 *
 * Kiểm: không phần tử nào tràn khung ô soạn (scrollWidth ≤ clientWidth, hộp con nằm trong hộp ô soạn), trang không
 * cuộn ngang, các thẻ «Khi nào đăng» không giao nhau, chữ thẻ không rớt từng từ, cột soạn ≥ 320px từ màn 1024px,
 * 0 lỗi console/JS. Kênh, wizard và xem trước được giả lập bằng `page.route` (không ghi gì lên máy chủ).
 * Chụp ảnh vào `test-results/.../composer-layout/` (đặt `COMPOSER_SHOTS=<thư mục>` để chép thêm ra chỗ khác).
 */

const SIZES = [
  { name: '1440', viewport: { width: 1440, height: 900 } },
  { name: '1280', viewport: { width: 1280, height: 800 } },
  // /soan: khung ô soạn ~810px — sát ngưỡng 2 cột (800px), cột soạn phải vẫn ≥ 320px.
  { name: '1160', viewport: { width: 1160, height: 800 } },
  { name: '1024', viewport: { width: 1024, height: 768 } },
  { name: '768', viewport: { width: 768, height: 1024 }, touch: true },
  { name: 'iphone-390', viewport: { width: 390, height: 844 }, touch: true, mobile: true, dpr: 3 },
  { name: 'pixel-9', viewport: { width: 412, height: 923 }, touch: true, mobile: true, dpr: 2.625 },
] as const

const ACCOUNT = { id: 990001, network: 'facebook', external_id: '0', name: 'AiiCafe Facebook', avatar_url: null, status: 'active', last_error: null, removed: false, inbox: 'on' }
const STEPS = ['industry', 'modules', 'data', 'channels', 'post'] as const
const wizardView = (enabled: boolean) => ({
  enabled,
  completed: !enabled,
  industry: 'cafe',
  sample_data: false,
  current: enabled ? 'post' : null,
  steps: STEPS.map((key) => ({ key, done: key !== 'post', skipped: false, can_skip: key === 'post' || key === 'channels', needs_admin: false })),
})
const CONTENT = 'Khai trương chi nhánh mới — giảm 20% mọi món trong tuần đầu. Ghé AiiCafe nhé! #aiicafe https://example.com/menu'

async function mockApi(page: Page, wizard: boolean) {
  await page.route(/\/api\/v1\/bootstrap(\?|$)/, async (route) => {
    const res = await route.fetch()
    const body = await res.json().catch(() => ({}))
    delete body.setup_wizard
    await route.fulfill({ response: res, json: body })
  })
  await page.route(/\/api\/v1\/setup\/wizard$/, (route) => route.fulfill({ json: wizardView(wizard) }))
  await page.route(/\/api\/v1\/social\/accounts$/, (route) => route.fulfill({ json: { data: [ACCOUNT] } }))
  await page.route(/\/api\/v1\/social\/posts\/preview$/, async (route) => {
    const body = route.request().postDataJSON() as { content: string }
    await route.fulfill({
      json: {
        data: {
          scheduled_at: null,
          from_queue: false,
          warnings: [],
          targets: [{ account_id: ACCOUNT.id, account_name: ACCOUNT.name, network: 'facebook', text: body.content, first_comment: null, length: body.content.length, limit: 63206, truncated_at: null, media: [], warnings: [] }],
        },
      },
    })
  })
}

/** Số đo bố cục của ô soạn đang hiện. */
async function measure(page: Page) {
  return page.locator('[data-slot="social-composer"]').evaluate((root) => {
    const r = root.getBoundingClientRect()
    const visible = (el: Element) => {
      const b = el.getBoundingClientRect()
      if (b.width < 2 || b.height < 2) return false // sr-only, ẩn
      for (let e: Element | null = el; e && e !== root.parentElement; e = e.parentElement) {
        const cs = getComputedStyle(e)
        if (cs.display === 'none' || cs.visibility === 'hidden') return false
        // sr-only: Tailwind v4 dùng `clip-path: inset(50%)` (bản cũ `clip: rect(0 0 0 0)`); con của khối sr-only cũng ẩn.
        if (cs.position === 'absolute' && ((cs.clip !== 'auto' && cs.clip !== '') || cs.clipPath !== 'none')) return false
      }
      return true
    }
    const label = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} «${(el.textContent ?? '').trim().slice(0, 40)}»`
    const overflow: string[] = []
    const outside: string[] = []
    /**
     * Vùng cuộn ngang CÓ CHỦ Ý — chỉ hàng ảnh trên điện thoại (`ul` `overflow-x-auto`). Thân ô soạn dưới 1024px cuộn dọc
     * (`overflow-y-auto` khiến overflow-x tính ra `auto`) nhưng KHÔNG được miễn: thứ gì làm nó cuộn ngang vẫn là lỗi.
     */
    const isStrip = (e: Element) => e.tagName === 'UL' && ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)
    const inScroller = (el: Element) => {
      for (let e = el.parentElement; e && e !== root; e = e.parentElement) if (isStrip(e)) return true
      return false
    }
    /** Có ::after tuyệt đối (vùng bấm nới kiểu `after:-inset-x-1`) ở chính nó hoặc con cháu. */
    const hasHitArea = (el: Element) => [el, ...el.querySelectorAll('*')].some((e) => getComputedStyle(e, '::after').position === 'absolute')
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || !visible(el)) continue
      const cs = getComputedStyle(el)
      const scrolls = isStrip(el)
      const ellipsis = cs.textOverflow === 'ellipsis'
      const formField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      // Vùng bấm nới bằng ::after tuyệt đối (vd `after:-inset-x-1`) vô hình, cũng đẩy scrollWidth của khối cha vài px.
      // Chỉ miễn phần thò ra nhỏ (≤ 8px) và chỉ khi có vùng bấm như thế; chữ tràn thật vẫn bị bắt.
      const extra = el.scrollWidth - el.clientWidth
      const hitArea = extra <= 8 && extra > 1 && hasHitArea(el)
      if (!scrolls && !ellipsis && !formField && !hitArea && el.scrollWidth > el.clientWidth + 1) overflow.push(`${label(el)} scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}`)
      const b = el.getBoundingClientRect()
      if ((b.left < r.left - 1 || b.right > r.right + 1) && !inScroller(el)) outside.push(`${label(el)} [${Math.round(b.left)}..${Math.round(b.right)}] ngoài [${Math.round(r.left)}..${Math.round(r.right)}]`)
    }
    const cards = [...root.querySelectorAll('[role="radiogroup"][aria-label="Thời điểm đăng"] > *')].filter(visible).map((el) => {
      const b = el.getBoundingClientRect()
      const lab = el.querySelector('label')!
      const lh = parseFloat(getComputedStyle(lab).lineHeight) || 20
      return { text: (lab.textContent ?? '').trim(), x: b.left, y: b.top, w: b.width, h: b.height, labelLines: Math.round(lab.getBoundingClientRect().height / lh) }
    })
    const overlaps: string[] = []
    for (let i = 0; i < cards.length; i++)
      for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i], c = cards[j]
        const ix = Math.min(a.x + a.w, c.x + c.w) - Math.max(a.x, c.x)
        const iy = Math.min(a.y + a.h, c.y + c.h) - Math.max(a.y, c.y)
        if (ix > 0.5 && iy > 0.5) overlaps.push(`«${a.text}» × «${c.text}» (${Math.round(ix)}×${Math.round(iy)}px)`)
      }
    const edit = root.querySelector('section[aria-label="Nội dung bài"]')
    const preview = root.querySelector('aside[aria-label="Xem trước"]')
    const boxOf = (el: Element | null) => (el && visible(el) ? el.getBoundingClientRect() : null)
    const e = boxOf(edit), p = boxOf(preview)
    const editPreviewOverlap = e && p ? Math.min(e.right, p.right) - Math.max(e.left, p.left) > 0.5 && Math.min(e.bottom, p.bottom) - Math.max(e.top, p.top) > 0.5 : false
    return {
      rootWidth: Math.round(r.width),
      pageScrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      editWidth: e ? Math.round(e.width) : null,
      overflow,
      outside,
      cards,
      overlaps,
      editPreviewOverlap,
    }
  })
}

function check(m: Awaited<ReturnType<typeof measure>>, viewportWidth: number) {
  expect.soft(m.pageScrollX, 'trang cuộn ngang').toBeLessThanOrEqual(0)
  expect.soft(m.overflow, 'phần tử tràn (scrollWidth > clientWidth)').toEqual([])
  expect.soft(m.outside, 'phần tử ra ngoài khung ô soạn').toEqual([])
  expect.soft(m.overlaps, 'thẻ «Khi nào đăng» chồng nhau').toEqual([])
  expect.soft(m.editPreviewOverlap, '«Xem trước» đè cột soạn').toBe(false)
  for (const c of m.cards) expect.soft(c.labelLines, `chữ thẻ «${c.text}» rớt dòng`).toBeLessThanOrEqual(2)
  if (viewportWidth >= 1024 && m.editWidth !== null) expect.soft(m.editWidth, 'cột soạn').toBeGreaterThanOrEqual(320)
}

const PLACES = [
  { name: 'wizard', url: '/dashboard', wizard: true },
  { name: 'soan', url: '/marketing/noi-dung/soan', wizard: false },
] as const

for (const size of SIZES) {
  test.describe(`ô soạn ${size.name}`, () => {
    test.use({
      viewport: size.viewport,
      hasTouch: 'touch' in size ? size.touch : false,
      isMobile: 'mobile' in size ? size.mobile : false,
      deviceScaleFactor: 'dpr' in size ? size.dpr : 1,
      storageState: hasRole('ADMIN') ? storageStatePath('ADMIN') : undefined,
    })

    for (const place of PLACES) {
      test(`${place.name}`, async ({ page }, testInfo) => {
        test.skip(!hasRole('ADMIN'), missingEnvReason('ADMIN'))
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
        page.on('console', (msg) => {
          if (msg.type() === 'error' && !/Failed to load resource|WebSocket connection|socket\.io/i.test(msg.text())) errors.push(msg.text().slice(0, 300))
        })
        await mockApi(page, place.wizard)
        await page.goto(place.url)
        const root = page.locator('[data-slot="social-composer"]')
        await expect(root).toBeVisible({ timeout: 30_000 })
        if (place.wizard) await expect(page.getByTestId('wizard-step-title')).toHaveText('Đăng bài đầu tiên')
        const desktop = size.viewport.width >= 1024
        await expect(root.getByText(ACCOUNT.name).first()).toBeVisible()

        const shots = path.join(testInfo.outputDir, '..', 'composer-layout')
        fs.mkdirSync(shots, { recursive: true })
        const extra = process.env.COMPOSER_SHOTS
        if (extra) fs.mkdirSync(extra, { recursive: true })
        const shot = async (tag: string) => {
          const file = `${place.name}-${size.name}-${tag}.png`
          await page.screenshot({ path: path.join(shots, file), fullPage: true })
          if (extra) fs.copyFileSync(path.join(shots, file), path.join(extra, file))
        }

        /** Chờ phông + hai khung hình (container query tính lại) thay cho đồng hồ thật. */
        const settle = () => page.evaluate(async () => {
          await document.fonts.ready
          await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))
        })

        // 1) Như ảnh lỗi: bài trống, 0 kênh.
        await settle()
        check(await measure(page), size.viewport.width)
        await shot('trong')

        // 2) Có nội dung + chọn kênh (hiện khối nội dung riêng, bình luận đầu, xem trước).
        await root.getByLabel('Nội dung bài đăng').fill(CONTENT)
        await root.locator('label', { hasText: ACCOUNT.name }).first().click()
        if (!desktop) {
          // Điện thoại/iPad: bước 2 «Xem lại và đăng» mới có «Khi nào đăng» + xem trước.
          check(await measure(page), size.viewport.width)
          await root.getByRole('button', { name: 'Tiếp' }).click()
          await expect(root.getByRole('radiogroup', { name: 'Thời điểm đăng' })).toBeVisible()
        }
        await expect(root.getByRole('radiogroup', { name: 'Thời điểm đăng' })).toBeVisible()
        // Xem trước đã có bài (phản hồi giả lập về) rồi mới đo.
        await expect(root.locator('aside[aria-label="Xem trước"]').getByText(CONTENT.slice(0, 30))).toBeVisible()
        await settle()
        const m = await measure(page)
        expect.soft(m.cards.length, 'đủ 4 thẻ «Khi nào đăng»').toBe(4)
        check(m, size.viewport.width)
        await shot('co-kenh')

        // 3) Lặp lại: thêm ô lịch lặp, vẫn không tràn.
        await root.locator('label', { hasText: 'Lặp lại' }).click() // ::after của nhãn phủ cả thẻ, bấm nhãn như người dùng
        await expect(root.getByRole('radio', { name: 'Lặp lại' })).toBeChecked()
        await settle()
        check(await measure(page), size.viewport.width)

        // Mobile (#720): wizard không phủ toàn màn, «Sửa» quay lại được; màn soạn riêng có ✕.
        if (!desktop) {
          const fixed = await root.evaluate((el) => getComputedStyle(el).position === 'fixed')
          expect.soft(fixed, 'chỉ màn soạn riêng phủ toàn màn').toBe(place.name === 'soan')
          await root.getByRole('button', { name: 'Quay lại sửa bài' }).click()
          if (place.name === 'soan') await expect(root.getByRole('button', { name: 'Đóng, không đăng' })).toBeVisible()
          else await expect(page.getByTestId('wizard-skip')).toBeVisible()
        }
        expect.soft(errors, 'lỗi console/JS').toEqual([])
      })
    }
  })
}
