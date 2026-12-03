/**
 * Icon phân hệ «Ô màu nhạt» (12/2026): MỘT bảng tông (`lib/module-tone.ts`) + MỘT bộ token màu (`app-tokens.css`)
 * + MỘT component (`<ModuleIcon>`). Khoá: đúng màu chủ dự án chọn cho 10 phân hệ chính, phân hệ khác ra màu ổn
 * định từ bảng ≥ 8 tông, mọi tông có đủ token sáng/tối + nối CSS, icon trắng trên nền đặc ≥ 3:1 (đồ hoạ).
 */
import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { render } from "@testing-library/react"
import { Gauge } from "lucide-react"
import { MODULE_TONE_BY_KEY, MODULE_TONE_EXTRA, moduleTone } from "@/lib/module-tone"
import { ModuleIcon } from "@/components/ui/module-icon"

const STYLES = join(__dirname, "../../styles")
const tokensCss = readFileSync(join(STYLES, "app-tokens.css"), "utf8")
const iconCss = readFileSync(join(STYLES, "module-icon.css"), "utf8")

function block(selector: string): string {
  const start = tokensCss.indexOf(`${selector} {`)
  expect(start, `không thấy khối ${selector}`).toBeGreaterThanOrEqual(0)
  return tokensCss.slice(start, tokensCss.indexOf("\n}", start))
}
const LIGHT = block('html:root[data-ui="app"]')
const DARK = block('html:root[data-ui="app"].dark')

function hex(src: string, name: string): string {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(src)
  if (!m) throw new Error(`thiếu token ${name}`)
  return m[1].toLowerCase()
}
const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4))
const lum = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const SNAPSHOT_CUSTOM = ["rose", "yellow", "yellow"]
const ALL_TONES = [...new Set([...Object.values(MODULE_TONE_BY_KEY), ...MODULE_TONE_EXTRA])]

describe("bảng tông theo phân hệ", () => {
  it("10 phân hệ chính đúng màu chủ dự án chọn (nét / nền ô, bản sáng)", () => {
    const want: Record<string, [string, string]> = {
      dashboard: ["#2563eb", "#dbeafe"], inbox: ["#0891b2", "#cffafe"], automation: ["#7c3aed", "#ede9fe"],
      social: ["#ea580c", "#ffedd5"], bat_dau: ["#db2777", "#fce7f3"], contacts: ["#059669", "#d1fae5"],
      // reports: nét hạ từ #d97706 (2,86:1) cho đạt 3:1; nền đặc khi chọn vẫn #d97706
      reports: ["#b45309", "#fef3c7"], kanban: ["#4f46e5", "#e0e7ff"], connections: ["#0d9488", "#ccfbf1"],
      settings: ["#475569", "#e2e8f0"],
    }
    expect(Object.keys(want)).toHaveLength(10)
    for (const [key, [fg, bg]] of Object.entries(want)) {
      const tone = moduleTone(key)
      expect(hex(LIGHT, `--color-app-mod-${tone}`), key).toBe(fg)
      expect(hex(LIGHT, `--color-app-mod-${tone}-soft`), key).toBe(bg)
    }
  })

  it("phân hệ khác: bảng ≥ 8 tông, không trùng tông phân hệ chính, cùng khoá luôn ra cùng màu", () => {
    expect(MODULE_TONE_EXTRA.length).toBeGreaterThanOrEqual(8)
    const main = new Set<string>(Object.values(MODULE_TONE_BY_KEY))
    for (const t of MODULE_TONE_EXTRA) expect(main.has(t)).toBe(false)
    // khoá «Phân hệ khác» đã biết: tông cố định, đôi một khác nhau
    const known = { products: "sky", pos: "rose", newsfeed: "purple", marketing_hub: "fuchsia", projects: "lime", briefings: "yellow" }
    for (const [key, tone] of Object.entries(known)) expect(moduleTone(key), key).toBe(tone)
    // khoá tuỳ biến: băm cố định — đổi thuật toán / thứ tự bảng là đổi màu của người dùng ⇒ test đỏ
    expect(["custom_don_hang", "custom_kho", "custom_hop_dong"].map(moduleTone)).toEqual(SNAPSHOT_CUSTOM)
    for (const key of ["custom_don_hang", "custom_kho"]) expect(MODULE_TONE_EXTRA as readonly string[]).toContain(moduleTone(key))
    // không lẫn thuộc tính của Object.prototype
    expect(moduleTone("constructor")).toMatch(/^[a-z]+$/)
    expect(moduleTone("toString")).toMatch(/^[a-z]+$/)
    // nhiều khoá khác nhau trải ra nhiều tông, không dồn về một màu
    const spread = new Set(Array.from({ length: 40 }, (_, i) => moduleTone(`custom_k${i}`)))
    expect(spread.size).toBeGreaterThanOrEqual(6)
  })

  it.each(ALL_TONES)("tông %s: đủ token sáng + tối và có rule nối trong module-icon.css", (tone) => {
    for (const src of [LIGHT, DARK]) {
      for (const suf of ["", "-soft", "-solid"]) hex(src, `--color-app-mod-${tone}${suf}`)
    }
    expect(iconCss).toContain(`.app-mod-ico[data-tone="${tone}"]`)
  })

  it.each(ALL_TONES)("tông %s: icon trắng trên nền đặc ≥ 3:1; nét trên nền ô ≥ 3:1 — cả sáng lẫn tối (WCAG 1.4.11)", (tone) => {
    for (const src of [LIGHT, DARK]) {
      expect(contrast("#ffffff", hex(src, `--color-app-mod-${tone}-solid`))).toBeGreaterThanOrEqual(3)
      expect(contrast(hex(src, `--color-app-mod-${tone}`), hex(src, `--color-app-mod-${tone}-soft`))).toBeGreaterThanOrEqual(3)
    }
  })
})

describe("<ModuleIcon>", () => {
  it("gắn tông theo khoá, cỡ, trạng thái chọn; ẩn với trình đọc màn hình", () => {
    const { container } = render(<ModuleIcon module="contacts" icon={Gauge} size="lg" active />)
    const el = container.querySelector(".app-mod-ico")!
    expect(el.getAttribute("data-tone")).toBe("emerald")
    expect(el.getAttribute("data-size")).toBe("lg")
    expect(el.hasAttribute("data-active")).toBe(true)
    expect(el.getAttribute("aria-hidden")).toBe("true")
    expect(el.querySelector("svg")).not.toBeNull()
  })
})
