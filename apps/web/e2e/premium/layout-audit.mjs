// Đo bố cục bằng số (không ước bằng mắt) ở 5 cỡ màn: 1440, 1024, 768 (iPad), 390 (iPhone), 412 (Pixel 9).
// Mỗi trang × mỗi cỡ:
//  - trang không cuộn ngang (scrollWidth ≤ clientWidth);
//  - nút/link/ô nhập không thò ra ngoài màn ngang (trừ khi nằm trong vùng tự cuộn);
//  - chữ không rớt từng chữ một dòng (khối chữ hẹp < 70px mà số dòng ≈ số chữ);
//  - hai phần tử bấm được (đang thấy, không phải cha/con) không chồng lên nhau quá 6×6px.
// API giả qua CDP Fetch (fixtures.mjs), Chrome hồ sơ tạm, không gọi máy chủ thật.
// Chạy: node e2e/premium/layout-audit.mjs [đường-dẫn…]   (web chạy ở BASE_URL, xem README cùng thư mục). Mã thoát 1 nếu có lỗi.
import { pathToFileURL } from "node:url"
import { BASE_URL, launch, mockApi, signIn } from "./harness.mjs"
import { handle } from "./fixtures.mjs"

export const FRAMES = {
  "1440": { width: 1440, height: 900 },
  "1024": { width: 1024, height: 768 },
  "768": { width: 768, height: 1024 },
  "390": { width: 390, height: 844 },
  "412": { width: 412, height: 915 },
}

export const PAGES = [
  "/dashboard",
  "/contacts",
  "/kanban",
  "/marketing",
  "/connections",
  "/inbox",
  "/products",
  "/pos",
  "/settings",
  "/settings?tab=members",
  "/contacts/new",
  "/reports",
  "/marketing/noi-dung/lich",
  "/marketing/tu-dong/binh-luan",
]

/** Hàm chạy TRONG trang: trả danh sách lỗi bố cục (chuỗi). Xuất riêng để test khác dùng lại. */
export const measureLayout = () => {
  const out = []
  const de = document.documentElement
  const W = window.innerWidth
  const H = window.innerHeight
  if (de.scrollWidth > de.clientWidth + 1) out.push(`tràn ngang: scrollWidth ${de.scrollWidth} > ${de.clientWidth}`)
  const vis = (el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    if (!(r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none")) return false
    // opacity không kế thừa: nút chỉ hiện khi hover nằm trong khối opacity-0 thì coi là ẩn.
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) if (Number(getComputedStyle(p).opacity) === 0) return false
    return true
  }
  // Khung thấy được: cắt theo mọi tổ tiên có overflow khác visible (mục menu bị vùng cuộn che thì không tính phần bị che).
  const clipRect = (el) => {
    const r = el.getBoundingClientRect()
    let [l, t, ri, b] = [r.left, r.top, r.right, r.bottom]
    // Phần tử fixed không bị khung của cha cắt (nó thoát khỏi luồng).
    if (getComputedStyle(el).position === "fixed") return { left: l, top: t, right: ri, bottom: b, width: Math.max(0, ri - l), height: Math.max(0, b - t) }
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        const q = p.getBoundingClientRect()
        l = Math.max(l, q.left); t = Math.max(t, q.top); ri = Math.min(ri, q.right); b = Math.min(b, q.bottom)
      }
      if (cs.position === "fixed") break
    }
    return { left: l, top: t, right: ri, bottom: b, width: Math.max(0, ri - l), height: Math.max(0, b - t) }
  }
  // Thấy thật: một trong vài điểm của phần tử là chính nó (hoặc con/cha) theo elementFromPoint.
  const hit = (el) => {
    const r = clipRect(el)
    if (r.width < 1 || r.height < 1) return false
    const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]]
    return pts.some(([x, y]) => {
      if (x < 0 || y < 0 || x > W || y > H) return false
      const e = document.elementFromPoint(x, y)
      return !!e && (e === el || el.contains(e) || e.contains(el))
    })
  }
  // Nằm trong lớp cố định (thanh đáy, nút nổi, thanh hành động): nội dung cuộn chạy bên dưới lớp đó là bình thường.
  const fixedLayer = (el) => {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const pos = getComputedStyle(p).position
      if (pos === "fixed" || pos === "sticky") return p
    }
    return null
  }
  const desc = (el) => {
    const t = (el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40)
    return `${el.tagName.toLowerCase()}${t ? ` «${t}»` : ""}`
  }
  // Vùng cuộn ngang CÓ CHỦ ĐÍCH (dải tab, bảng rộng…). `main` (overflow-auto cho cuộn dọc) không tính — tràn ngang của nó
  // kiểm riêng bên dưới.
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.tagName === "MAIN") return false
      if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) return true
    }
    return false
  }
  for (const m of document.querySelectorAll("main")) {
    if (vis(m) && m.scrollWidth > m.clientWidth + 1) out.push(`tràn ngang trong main: scrollWidth ${m.scrollWidth} > ${m.clientWidth}`)
  }
  for (const el of document.querySelectorAll("button, a, input, textarea, select, h1, h2, h3, p, label, [role=button], img")) {
    if (!vis(el)) continue
    // Phần bị cha overflow hidden/clip cắt thì không thấy: đo theo khung thấy được.
    const r = clipRect(el)
    if (r.width < 1) continue
    if ((r.right > W + 2 || r.left < -2) && !inScroller(el)) out.push(`ra ngoài màn ngang: ${desc(el)} (${Math.round(r.left)}..${Math.round(r.right)}, màn ${W})`)
  }
  for (const el of document.querySelectorAll("h1, h2, h3, p, span, button, label, td, th, a")) {
    if (!vis(el) || !hit(el) || el.children.length > 2) continue
    const t = (el.innerText || "").trim()
    if (t.length < 6) continue
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const lh = Number.parseFloat(cs.lineHeight) || 20
    // Chiều cao phần chữ (trừ padding/viền), không thì ô bảng/nút có padding bị đếm thành nhiều dòng.
    const inner = r.height - Number.parseFloat(cs.paddingTop) - Number.parseFloat(cs.paddingBottom) - Number.parseFloat(cs.borderTopWidth) - Number.parseFloat(cs.borderBottomWidth)
    const lines = Math.round(inner / lh)
    if (lines >= 3 && r.width < 70 && lines >= t.split(/\s+/).length * 0.8) out.push(`chữ rớt từng chữ: ${desc(el)} rộng ${Math.round(r.width)}px, ${lines} dòng`)
  }
  const targets = [...document.querySelectorAll("button, a[href], [role=button], input, textarea, select")]
    .filter((el) => vis(el) && hit(el))
    .map((el) => [el, clipRect(el), fixedLayer(el)])
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      const [a, ra, fa] = targets[i]
      const [b, rb, fb] = targets[j]
      if (a.contains(b) || b.contains(a)) continue
      // Một bên ở lớp cố định, bên kia là nội dung cuộn: không phải lỗi bố cục (nội dung cuộn qua dưới thanh/nút nổi).
      if (!!fa !== !!fb) continue
      // Nút nằm gọn trong ô nhập (biểu tượng tìm, xoá chữ): cố ý.
      const inside = (x, y) => x.left >= y.left - 1 && x.right <= y.right + 1 && x.top >= y.top - 1 && x.bottom <= y.bottom + 1
      if ((a.matches("input, textarea") && inside(rb, ra)) || (b.matches("input, textarea") && inside(ra, rb))) continue
      const ix = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
      const iy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
      if (ix > 6 && iy > 6) out.push(`chồng nhau: ${desc(a)} ↔ ${desc(b)} (${Math.round(ix)}×${Math.round(iy)}px)`)
    }
  }
  return [...new Set(out)]
}

export async function auditLayout(path, frameKey) {
  const h = await launch({ viewport: FRAMES[frameKey] })
  try {
    await signIn(h.context)
    await mockApi(h.cdp, (req) => handle(req))
    // Không chờ networkidle: socket thông báo tự nối lại liên tục nên mạng không bao giờ "im".
    await h.page.goto(`${BASE_URL}${path}`, { waitUntil: "load", timeout: 180_000 })
    // Không thấy `main` (bị đá về /login, trang lỗi) ⇒ báo lỗi, không cho qua.
    await h.page.locator("main").first().waitFor({ timeout: 60_000 })
    await h.page.waitForTimeout(2500)
    return await h.page.evaluate(measureLayout)
  } finally {
    await h.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pages = process.argv.slice(2).length ? process.argv.slice(2) : PAGES
  let bad = 0
  for (const path of pages) {
    for (const key of Object.keys(FRAMES)) {
      let issues
      try {
        issues = await auditLayout(path, key)
      } catch (e) {
        issues = [`không mở được trang: ${String(e).split("\n")[0].slice(0, 160)}`]
      }
      if (issues.length) {
        bad += issues.length
        console.log(`✗ ${path} @${key}`)
        for (const i of issues) console.log(`    ${i}`)
      } else {
        console.log(`✓ ${path} @${key}`)
      }
    }
  }
  console.log(bad ? `\n${bad} lỗi bố cục` : "\nKhông có lỗi bố cục")
  process.exit(bad ? 1 : 0)
}
