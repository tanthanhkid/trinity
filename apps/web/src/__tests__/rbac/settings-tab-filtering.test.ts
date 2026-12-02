/**
 * Cài đặt: tab nào hiện với vai trò nào (Chủ sở hữu/Quản trị viên thấy hết, Thành viên chỉ thấy Hồ sơ, Thông báo,
 * Tổ chức, Thành viên). Dùng đúng hàm lọc của trang.
 */
import { describe, expect, it } from "vitest"
import { resolveOrgFeatures, type OrgFeatures } from "@trinity/rbac"
import { ALL_TABS, TAB_GROUPS, isSettingsTabVisible } from "@/app/(dashboard)/settings/page"

function visible(isAdmin: boolean, features?: OrgFeatures): string[] {
  return ALL_TABS.filter((t) => isSettingsTabVisible(t, isAdmin, features)).map((t) => t.value)
}

describe("Settings tabs theo vai trò", () => {
  it("Thành viên chỉ thấy Hồ sơ, Tổ chức, Thành viên, Thông báo", () => {
    expect(visible(false).sort()).toEqual(["members", "notifications", "org", "profile"])
  })

  it("Quản trị viên / Chủ sở hữu thấy mọi tab", () => {
    expect(visible(true).sort()).toEqual(ALL_TABS.map((t) => t.value).sort())
  })

  it("Thành viên không thấy mục tích hợp, khoá API, tính năng, danh mục", () => {
    const v = visible(false)
    for (const hidden of ["api-keys", "features", "customer-lists", "sales-assistant", "briefings"]) {
      expect(v).not.toContain(hidden)
    }
  })

  it("công tắc tính năng tắt thì ẩn tab với cả Quản trị viên", () => {
    const features = resolveOrgFeatures({ contacts: false })
    expect(visible(true, features)).not.toContain("customer-lists")
  })

  it("Người dùng / Vai trò / Team đã gộp vào Thành viên, Phòng ban đã bỏ; mọi tab trong nhóm đều tồn tại", () => {
    const values: string[] = ALL_TABS.map((t): string => t.value)
    for (const gone of ["users", "roles", "teams", "departments"]) expect(values).not.toContain(gone)
    for (const g of TAB_GROUPS) for (const t of g.tabs as readonly string[]) expect(values).toContain(t)
  })

  it("menu cột trái theo thiết kế: Cửa hàng · Gửi tin & thông báo · … · Khác có «Phân hệ khác» (giữ value `features` cho link cũ)", () => {
    expect(TAB_GROUPS[0].label).toBe("Cửa hàng")
    const khac = TAB_GROUPS.find((g) => g.label === "Khác")
    expect(khac?.tabs).toContain("features")
    expect(ALL_TABS.find((t) => t.value === "features")?.label).toBe("Phân hệ khác")
    const all = TAB_GROUPS.flatMap((g) => g.tabs as readonly string[])
    expect(new Set(all).size).toBe(ALL_TABS.length)
  })
})
