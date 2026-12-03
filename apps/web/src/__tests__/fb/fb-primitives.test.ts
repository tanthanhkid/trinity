import { describe, expect, it } from "vitest"
import { pickCurrentFanpage, fanpageNeedsReconnect } from "@/hooks/use-current-fanpage"
import { activePageTab } from "@/components/fb/page-tabs"
import { FB_SECTIONS } from "@/components/fb/fb-sections"
import { fanpageInitials } from "@/components/app-shell/fanpage-switcher"
import { collectMenuHrefs, resolveActiveHref, isItemActive } from "@/components/app-shell/nav-active"
import { menuItems } from "@/components/nav-config"
import { withExtraMenuItems } from "@/components/app-shell/menu-extra"
import type { FacebookPageView } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

const page = (page_id: string, extra: Partial<FacebookPageView> = {}): FacebookPageView => ({
  id: Number(page_id), page_id, name: `Page ${page_id}`, token_status: "active", token_checked_at: null, token_expires_at: null,
  data_access_expires_at: null, subscribed: true, default_assignee_id: 1, contact_source_id: 1, is_active: true,
  created_at: "2026-12-01T00:00:00Z", posting: "on", disconnected: false, ...extra,
})

describe("Fanpage đang làm việc", () => {
  it("không có Page ⇒ null", () => expect(pickCurrentFanpage([], "1")).toBeNull())
  it("Page đã lưu còn trong danh sách ⇒ giữ", () => expect(pickCurrentFanpage([page("1"), page("2")], "2")?.page_id).toBe("2"))
  it("Page đã lưu không còn ⇒ Page đầu tiên còn nối", () => {
    expect(pickCurrentFanpage([page("1", { disconnected: true }), page("2")], "9")?.page_id).toBe("2")
  })
  it("Page mất quyền cần nối lại", () => {
    expect(fanpageNeedsReconnect(page("1", { token_status: "invalid" }))).toBe(true)
    expect(fanpageNeedsReconnect(page("1"))).toBe(false)
  })
  it("chữ đại diện hai từ đầu", () => expect(fanpageInitials("Bánh Mây – Bánh kem")).toBe("BM"))
})

describe("Tab trang", () => {
  const tabs = [
    { href: "/marketing/tu-dong/binh-luan", label: "Bình luận" },
    { href: "/marketing/tu-dong/kich-ban", label: "Kịch bản" },
    { href: "/marketing/tu-dong/mau", label: "Thư viện mẫu" },
  ]
  it("khớp route và route con", () => {
    expect(activePageTab("/marketing/tu-dong/kich-ban", tabs)).toBe("/marketing/tu-dong/kich-ban")
    expect(activePageTab("/marketing/tu-dong/mau/chao-khach", tabs)).toBe("/marketing/tu-dong/mau")
    expect(activePageTab("/contacts", tabs)).toBeNull()
  })
  it("màn soạn bài không tô sáng tab «Lịch» (Bài đã đăng, Kênh vẫn thuộc Lịch)", () => {
    const lich = FB_SECTIONS.find((s) => s.key === "lich-dang")!.tabs
    expect(activePageTab("/marketing/noi-dung/soan", lich)).toBeNull()
    expect(activePageTab("/marketing/noi-dung/bai-dang", lich)).toBe("/marketing/noi-dung/lich")
    expect(activePageTab("/marketing/noi-dung/kenh", lich)).toBe("/marketing/noi-dung/lich")
  })
})

describe("Menu sáng theo route cũ của Marketing", () => {
  const items = withExtraMenuItems(menuItems)
  const hrefs = collectMenuHrefs(items, () => [])
  const lit = (path: string) => {
    const a = resolveActiveHref(path, hrefs)
    return items.filter((i) => i.href && isItemActive(a, i.href, ...(i.activePrefixes ?? []))).map((i) => i.key)
  }
  it("mỗi route đúng một mục sáng", () => {
    expect(lit("/marketing/tu-dong/kich-ban")).toEqual(["automation"])
    expect(lit("/marketing/chien-dich/messenger")).toEqual(["contacts"])
    expect(lit("/marketing/noi-dung/soan")).toEqual(["social"])
    expect(lit("/marketing/hieu-qua/bai-dang")).toEqual(["social"])
    expect(lit("/marketing/hieu-qua/khach")).toEqual(["reports"])
    expect(lit("/inbox")).toEqual(["inbox"])
  })
})
