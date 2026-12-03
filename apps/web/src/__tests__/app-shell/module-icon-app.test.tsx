/**
 * Icon phân hệ «Ô màu nhạt» ngoài menu trái: tiêu đề trang, trạng thái rỗng, icon mặc định lấy từ khai báo menu.
 */
import { describe, expect, it } from "vitest"
import { render } from "@testing-library/react"
import { Gauge, Search } from "lucide-react"
import { ModuleIcon } from "@/components/ui/module-icon"
import { EmptyState } from "@/components/ui/empty-state"
import { ShellEmptyState } from "@/components/app-shell/empty-state"
import { ShellPageHeader } from "@/components/app-shell/page-header"
import { moduleIconFor } from "@/components/module-registry"
import { menuItems } from "@/components/nav-config"
import { moduleTone } from "@/lib/module-tone"

describe("ModuleIcon dùng ngoài menu", () => {
  it("view ghim của bảng tuỳ biến cùng màu với bảng (menu ↔ tiêu đề trang)", () => {
    expect(moduleTone("custom_don_hang__kanban")).toBe(moduleTone("custom_don_hang"))
  })

  it("không truyền icon ⇒ lấy đúng icon của phân hệ trên menu trái", () => {
    expect(moduleIconFor("dashboard")).toBe(menuItems.find((i) => i.key === "dashboard")!.icon)
    expect(moduleIconFor("inbox")).toBeTruthy()
    expect(moduleIconFor("bat_dau")).toBeTruthy()
    const { container } = render(<ModuleIcon module="dashboard" size="lg" />)
    expect(container.querySelector(".app-mod-ico svg")).not.toBeNull()
  })

  it("tiêu đề trang: có module ⇒ có ô icon màu phân hệ; không có ⇒ không vẽ ô", () => {
    const withMod = render(<ShellPageHeader module="products" title="Sản phẩm" />)
    expect(withMod.container.querySelector('.app-mod-ico[data-tone="sky"][data-size="lg"]')).not.toBeNull()
    const without = render(<ShellPageHeader title="X" icon={Gauge} />)
    expect(without.container.querySelector(".app-mod-ico")).toBeNull()
  })

  it("trạng thái rỗng (cả 2 dáng + ShellEmptyState): có module ⇒ icon nằm trong ô màu phân hệ", () => {
    for (const ui of [
      <EmptyState key="a" module="contacts" icon={Search} message="m" />,
      <EmptyState key="b" variant="ax" module="contacts" icon={Search} message="m" />,
      <ShellEmptyState key="c" module="contacts" icon={Search} title="t" />,
    ]) {
      const { container, unmount } = render(ui)
      expect(container.querySelector('.app-mod-ico[data-tone="emerald"]')).not.toBeNull()
      unmount()
    }
  })
})
