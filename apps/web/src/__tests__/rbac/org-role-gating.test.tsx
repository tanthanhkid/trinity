import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"

let storeState: Record<string, unknown> = {}
vi.mock("@/store/auth", () => ({ useAuthStore: (sel: (s: unknown) => unknown) => sel(storeState) }))
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ isLoading: false }) }))

import { AdminGate, AdminOnly, OwnerOnly, useOrgRole } from "@/lib/rbac"
import { memberActions } from "@/app/(dashboard)/settings/_components/org/settings-members"
import { parseEmails } from "@/lib/org-api"

function setRole(role: "owner" | "admin" | "member" | null) {
  storeState = { role, isAdmin: role === "owner" || role === "admin", isOwner: role === "owner" }
}

function Probe() {
  const r = useOrgRole()
  return <span data-testid="p">{`${r.role}|${r.roleLabel}|${r.isAdmin}|${r.isOwner}`}</span>
}

beforeEach(() => setRole(null))

describe("useOrgRole / AdminOnly / OwnerOnly / AdminGate", () => {
  it("chưa biết vai trò: không mở quyền nào", () => {
    render(<><Probe /><AdminOnly>admin</AdminOnly><OwnerOnly>owner</OwnerOnly></>)
    expect(screen.getByTestId("p")).toHaveTextContent("null||false|false")
    expect(screen.queryByText("admin")).toBeNull()
    expect(screen.queryByText("owner")).toBeNull()
  })

  it("Thành viên không thấy phần Quản trị, cổng trang báo «Chỉ Quản trị viên chỉnh được mục này»", () => {
    setRole("member")
    render(<><AdminOnly>nut-xuat</AdminOnly><AdminGate><div>trang-admin</div></AdminGate></>)
    expect(screen.queryByText("nut-xuat")).toBeNull()
    expect(screen.queryByText("trang-admin")).toBeNull()
    expect(screen.getByRole("alert")).toHaveTextContent("Chỉ Quản trị viên chỉnh được mục này")
  })

  it("Quản trị viên thấy phần Quản trị nhưng không thấy phần Chủ sở hữu", () => {
    setRole("admin")
    render(<><AdminOnly>nut-xuat</AdminOnly><OwnerOnly>xoa-to-chuc</OwnerOnly><AdminGate><div>trang-admin</div></AdminGate></>)
    expect(screen.getByText("nut-xuat")).toBeInTheDocument()
    expect(screen.getByText("trang-admin")).toBeInTheDocument()
    expect(screen.queryByText("xoa-to-chuc")).toBeNull()
  })

  it("Chủ sở hữu thấy tất cả, kể cả cổng owner", () => {
    setRole("owner")
    render(<><OwnerOnly>xoa-to-chuc</OwnerOnly><AdminGate owner><div>chuyen-chu</div></AdminGate><Probe /></>)
    expect(screen.getByText("xoa-to-chuc")).toBeInTheDocument()
    expect(screen.getByText("chuyen-chu")).toBeInTheDocument()
    expect(screen.getByTestId("p")).toHaveTextContent("owner|Chủ sở hữu|true|true")
  })

  it("Quản trị viên qua cổng owner: báo chỉ Chủ sở hữu", () => {
    setRole("admin")
    render(<AdminGate owner><div>chuyen-chu</div></AdminGate>)
    expect(screen.getByRole("alert")).toHaveTextContent("Chỉ Chủ sở hữu")
  })
})

describe("thao tác trên dòng thành viên", () => {
  const owner = { id: 1, role: "owner" } as never
  const admin = { id: 2, role: "admin" } as never
  const member = { id: 3, role: "member" } as never
  it("Thành viên không có thao tác nào", () => {
    expect(memberActions(member, 3, false)).toEqual([])
    expect(memberActions(admin, 3, false)).toEqual([])
  })
  it("Quản trị: đổi vai trò và xoá thành viên khác, không đụng Chủ sở hữu, không tự thao tác", () => {
    expect(memberActions(member, 2, true)).toEqual(["role", "remove"])
    expect(memberActions(owner, 2, true)).toEqual([])
    expect(memberActions(admin, 2, true)).toEqual([])
  })
})

describe("parseEmails", () => {
  it("tách theo dấu phẩy, chấm phẩy, xuống dòng; bỏ trùng; hạ chữ thường", () => {
    expect(parseEmails("A@x.vn, b@x.vn;\nc@x.vn  a@x.vn")).toEqual(["a@x.vn", "b@x.vn", "c@x.vn"])
    expect(parseEmails("  ")).toEqual([])
  })
})
