import { describe, expect, it } from "vitest"
import { act, render } from "@testing-library/react"
import { revealInList, useActiveTabInView } from "@/hooks/use-active-tab-in-view"

/** jsdom không dựng bố cục: giả hộp của dải tab (0–300px, cuộn được 900px) và tab theo `scrollLeft` hiện tại. */
function fakeLayout(list: HTMLElement, tabs: HTMLElement[], width = 150) {
  Object.defineProperty(list, "clientWidth", { configurable: true, get: () => 300 })
  Object.defineProperty(list, "scrollWidth", { configurable: true, get: () => tabs.length * width })
  list.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 44, width: 300, height: 44, x: 0, y: 0, toJSON: () => ({}) })
  tabs.forEach((t, i) => {
    t.getBoundingClientRect = () => {
      const left = i * width - list.scrollLeft
      return { left, right: left + width, top: 0, bottom: 44, width, height: 44, x: left, y: 0, toJSON: () => ({}) }
    }
  })
}

describe("revealInList", () => {
  it("tab nằm ngoài mép phải ⇒ cuộn vừa đủ (chừa 16px)", () => {
    const list = document.createElement("div")
    const tabs = Array.from({ length: 6 }, () => list.appendChild(document.createElement("a")))
    fakeLayout(list, tabs)
    revealInList(list, tabs[4]) // 600–750
    expect(list.scrollLeft).toBe(750 - 300 + 16)
  })
  it("tab đầu ở mép trái ⇒ không cuộn quá đầu dải", () => {
    const list = document.createElement("div")
    const tabs = Array.from({ length: 6 }, () => list.appendChild(document.createElement("a")))
    fakeLayout(list, tabs)
    revealInList(list, tabs[0])
    expect(list.scrollLeft).toBe(0)
  })
  it("dải không tràn ⇒ không làm gì", () => {
    const list = document.createElement("div")
    const tabs = [list.appendChild(document.createElement("a"))]
    fakeLayout(list, tabs, 100)
    revealInList(list, tabs[0])
    expect(list.scrollLeft).toBe(0)
  })
})

function Strip({ active }: { active: number }) {
  const ref = useActiveTabInView<HTMLElement>()
  return (
    <nav ref={ref} data-testid="strip">
      {Array.from({ length: 6 }, (_, i) => <a key={i} aria-current={i === active ? "page" : undefined}>Tab {i}</a>)}
    </nav>
  )
}

describe("useActiveTabInView", () => {
  it("đổi tab đang chọn ⇒ dải tự cuộn tới tab đó", async () => {
    const { getByTestId, rerender } = render(<Strip active={0} />)
    const list = getByTestId("strip")
    fakeLayout(list, Array.from(list.children) as HTMLElement[])
    await act(async () => rerender(<Strip active={5} />))
    expect(list.scrollLeft).toBe(900 - 300) // tab cuối: cuộn tới hết dải (không vượt)
  })

  it("node con thêm vào (badge) mà tab đang chọn không đổi ⇒ không kéo dải về", async () => {
    const { getByTestId } = render(<Strip active={5} />)
    const list = getByTestId("strip")
    fakeLayout(list, Array.from(list.children) as HTMLElement[])
    list.scrollLeft = 0 // người dùng vuốt về đầu
    await act(async () => { list.appendChild(document.createElement("span")) })
    expect(list.scrollLeft).toBe(0)
  })

  it("tab đang chọn bị dời chỗ (tab trước nó ẩn đi) ⇒ cuộn lại", async () => {
    const { getByTestId } = render(<Strip active={5} />)
    const list = getByTestId("strip")
    const tabs = Array.from(list.children) as HTMLElement[]
    fakeLayout(list, tabs)
    let left = 750
    Object.defineProperty(tabs[5], "offsetLeft", { configurable: true, get: () => left })
    list.scrollLeft = 0
    left = 600
    await act(async () => { list.appendChild(document.createElement("span")) })
    expect(list.scrollLeft).toBeGreaterThan(0)
  })

  it("người dùng đã vuốt tab đang chọn ra ngoài ⇒ tab bị dời chỗ (badge tab trước) không kéo dải về", async () => {
    const { getByTestId } = render(<Strip active={5} />)
    const list = getByTestId("strip")
    const tabs = Array.from(list.children) as HTMLElement[]
    fakeLayout(list, tabs)
    let left = 750
    Object.defineProperty(tabs[5], "offsetLeft", { configurable: true, get: () => left })
    list.scrollLeft = 0
    list.dispatchEvent(new Event("scroll"))
    left = 760
    await act(async () => { list.appendChild(document.createElement("span")) })
    expect(list.scrollLeft).toBe(0)
  })
})
