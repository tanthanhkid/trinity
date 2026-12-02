import { describe, expect, it } from "vitest"
import { ALL_PERMISSIONS, PERMISSIONS, type Grants } from "@trinity/rbac"
import { menuItems, NAV_GROUPS } from "@/components/nav-config"
import { isItemVisible } from "@/components/nav-visibility"
import { withExtraMenuItems } from "@/components/app-shell/menu-extra"
import { groupMenuItems } from "@/components/app-shell/menu-groups"

function fullGrants(): Grants {
  const g: Grants = {}
  for (const p of ALL_PERMISSIONS) g[p] = PERMISSIONS[p].scoped ? "all" : true
  return g
}

const all = withExtraMenuItems(menuItems)
const visible = (grants: Grants) => all.filter((i) => isItemVisible(i, grants))
const keys = (items: readonly { key: string }[]) => items.map((i) => i.key)

describe("menu Facebook 8 mục + nhóm «Phân hệ khác»", () => {
  it("chỉ phân hệ ngoài vòng Facebook mới có group; group nằm trong NAV_GROUPS", () => {
    const valid = new Set(NAV_GROUPS.map((g) => g.key))
    const grouped = new Set(["products", "pos", "kanban", "newsfeed", "projects", "marketing_hub"])
    for (const item of all) {
      if (grouped.has(item.key)) expect(valid.has(item.group!), item.key).toBe(true)
      else expect(item.group, item.key).toBeUndefined()
    }
  })

  it("quản trị: 8 mục chính đúng thứ tự (Kết nối + Cài đặt ở chân), phân hệ khác gom một nhóm", () => {
    const { ungrouped, sections } = groupMenuItems(visible(fullGrants()))
    expect(keys(ungrouped)).toEqual(["dashboard", "inbox", "automation", "contacts", "social", "reports", "connections", "settings"])
    expect(sections.map((s) => s.title)).toEqual(["Phân hệ khác"])
    expect(keys(sections[0].items)).toEqual(["products", "pos", "kanban", "newsfeed", "marketing_hub"])
  })

  it("RBAC: nhóm không còn mục nào được thấy thì ẩn cả tiêu đề", () => {
    const { sections } = groupMenuItems(visible({ "contacts.view": "own" }))
    for (const s of sections) expect(s.items.map((i) => i.key)).not.toContain("kanban")
    expect(sections.find((s) => s.key === "khac")?.items.map((i) => i.key)).toEqual(["newsfeed"])
  })

  it("không có quyền gì: chỉ các mục mở cho mọi người đăng nhập, không nhóm rỗng", () => {
    const { sections } = groupMenuItems(visible({}))
    for (const s of sections) expect(s.items.length).toBeGreaterThan(0)
  })
})
