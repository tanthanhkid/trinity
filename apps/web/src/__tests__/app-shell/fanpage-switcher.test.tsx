import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

// #731: bấm ô Fanpage ở đầu thanh bên mở menu ⇒ Base UI văng lỗi #31 (GroupLabel nằm ngoài Group) ⇒ màn lỗi toàn trang.
const pages = [
  { page_id: "p1", name: "Trang Một", is_active: true },
  { page_id: "p2", name: "Trang Hai", is_active: false },
]
const setCurrent = vi.fn()
vi.mock("@/hooks/use-current-fanpage", () => ({
  useCurrentFanpage: () => ({ enabled: true, isLoading: false, pages, current: pages[0], setCurrent }),
  fanpageNeedsReconnect: () => false,
}))
vi.mock("@/components/app-shell/hover-link", () => ({
  HoverLink: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

import { FanpageSwitcher } from "@/components/app-shell/fanpage-switcher"

describe("FanpageSwitcher", () => {
  it("mở danh sách Fanpage không văng lỗi và đổi được Page", async () => {
    render(<FanpageSwitcher />)
    fireEvent.click(screen.getByRole("button", { name: /Fanpage đang chọn: Trang Một/ }))
    expect(await screen.findByText("Trang Hai")).toBeInTheDocument()
    expect(screen.getByText("Quản lý Fanpage")).toBeInTheDocument()
    fireEvent.click(screen.getByText("Trang Hai"))
    expect(setCurrent).toHaveBeenCalledWith("p2")
  })
})

// Chặn tái phát ở chỗ khác: tệp nào dùng DropdownMenuLabel thì cũng phải bọc bằng DropdownMenuGroup.
describe("DropdownMenuLabel luôn nằm trong DropdownMenuGroup", () => {
  const root = join(__dirname, "..", "..")
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) {
        if (name !== "__tests__" && name !== "node_modules") walk(p)
      } else if (p.endsWith(".tsx") && !p.endsWith(join("ui", "dropdown-menu.tsx"))) files.push(p)
    }
  }
  walk(root)

  it("mỗi <DropdownMenuLabel> có <DropdownMenuGroup> mở trước nó và chưa đóng", () => {
    const bad: string[] = []
    for (const f of files) {
      const src = readFileSync(f, "utf8")
      let idx = src.indexOf("<DropdownMenuLabel")
      while (idx !== -1) {
        const before = src.slice(0, idx)
        const opened = (before.match(/<DropdownMenuGroup(?![^>]*\/>)[\s>]/g) ?? []).length
        const closed = (before.match(/<\/DropdownMenuGroup>/g) ?? []).length
        if (opened <= closed) bad.push(`${f.slice(root.length + 1)}:${before.split("\n").length}`)
        idx = src.indexOf("<DropdownMenuLabel", idx + 1)
      }
    }
    expect(bad).toEqual([])
  })
})
