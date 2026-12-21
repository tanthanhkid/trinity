/**
 * Phần JS của lớp chuyển động (styles/app-motion.css): đếm số, nền trượt cho mục đang chọn, vệt sáng theo con trỏ.
 * Không đổi dữ liệu hay sự kiện của component — chỉ đọc DOM, đặt biến CSS, thêm phần tử trang trí aria-hidden.
 * Trả về hàm gỡ để component React (components/app-motion.tsx) dọn khi rời nhóm (dashboard).
 */
import { groupThousands } from "@/lib/text-scan"

const COUNT_SEL = '.ax-amount, [data-slot="hero-card-tile"] > b'
const CARD_SEL = '.shadow-ax-card, .ax-card'
const NUM_RE = /^\d{1,3}(?:[.,]\d{3})*$|^\d+$/
const counting = new WeakSet<Element>()

function easeOut(t: number) {
  return 1 - Math.pow(1 - t, 4)
}

/** Đếm từ `from` lên số đang hiện. React ghi đè giữa chừng ⇒ dừng, giữ số của React. */
function countUp(el: Element, from = 0) {
  const node = el.firstChild
  if (!node || node.nodeType !== Node.TEXT_NODE || el.childNodes.length !== 1) return
  const text = (node.nodeValue || "").trim()
  if (!NUM_RE.test(text)) return
  const to = Number.parseInt(text.replace(/[.,]/g, ""), 10)
  if (!(to > from) || to > 1e9 || counting.has(el)) return
  counting.add(el)
  const sep = text.includes(".") ? "." : text.includes(",") ? "," : ""
  const fmt = (n: number) => (sep ? groupThousands(String(n), sep) : String(n))
  const dur = Math.min(900, 420 + Math.log10(to + 1) * 160)
  const t0 = performance.now()
  let last = fmt(from)
  node.nodeValue = last
  const step = (t: number) => {
    if (node.nodeValue !== last) return void counting.delete(el) // React đã đổi số
    const k = Math.min(1, (t - t0) / dur)
    last = k < 1 ? fmt(Math.round(from + (to - from) * easeOut(k))) : text
    node.nodeValue = last
    if (k < 1) requestAnimationFrame(step)
    else counting.delete(el)
  }
  requestAnimationFrame(step)
}

type PillSpec = { host: () => Element | null; items: (host: Element) => Element[]; active: (items: Element[]) => Element | null }

/** Mục menu trái đang mở: href khớp dài nhất với đường dẫn hiện tại. */
function bestHref(items: Element[]) {
  const path = location.pathname
  let best: Element | null = null
  let len = -1
  for (const it of items) {
    const href = it.getAttribute("href")
    if (!href || !href.startsWith("/")) continue
    const h = href.split("?")[0].replace(/\/$/, "") || "/"
    if ((path === h || path.startsWith(h + "/")) && h.length > len) {
      best = it
      len = h.length
    }
  }
  return best
}

const PILLS: PillSpec[] = [
  {
    host: () => document.querySelector('[data-slot="sidebar-content"]'),
    items: (h) => Array.from(h.querySelectorAll('[data-slot="sidebar-menu-button"]')),
    // Menu trái tự đánh dấu mục đang mở bằng `data-active`; không có thì đoán theo đường dẫn.
    active: (items) => items.find((i) => i.hasAttribute("data-active")) || bestHref(items),
  },
  {
    host: () => document.querySelector("main nav.sticky"),
    items: (h) => Array.from(h.querySelectorAll("a")),
    active: (items) => items.find((a) => a.getAttribute("aria-current") === "page") || null,
  },
]

function syncPill(spec: PillSpec) {
  const host = spec.host() as HTMLElement | null
  if (!host) return
  const items = spec.items(host)
  const act = spec.active(items) as HTMLElement | null
  let pill = host.querySelector(":scope > .am-pill") as HTMLElement | null
  items.forEach((i) => {
    if (i !== act) i.removeAttribute("data-am-on")
  })
  if (!act || act.offsetParent === null) {
    if (pill) pill.style.opacity = "0"
    return
  }
  const fresh = !pill
  if (!pill) {
    pill = document.createElement("span")
    pill.className = "am-pill"
    pill.setAttribute("aria-hidden", "true")
    pill.dataset.instant = ""
    host.setAttribute("data-am-pill-host", "")
    if (getComputedStyle(host).position === "static") host.style.position = "relative"
    host.prepend(pill)
  }
  if (!act.hasAttribute("data-am-on")) {
    // Lấy màu nền "đang chọn" của chính component trước khi ẩn nó đi.
    const bg = getComputedStyle(act).backgroundColor
    if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") host.style.setProperty("--am-pill-bg", bg)
    act.setAttribute("data-am-on", "")
  }
  const hr = host.getBoundingClientRect()
  const ar = act.getBoundingClientRect()
  pill.style.opacity = "1"
  pill.style.width = ar.width + "px"
  pill.style.height = ar.height + "px"
  pill.style.borderRadius = getComputedStyle(act).borderRadius
  pill.style.transform = `translate(${ar.left - hr.left + host.scrollLeft}px, ${ar.top - hr.top + host.scrollTop}px)`
  if (fresh) {
    void pill.offsetWidth
    requestAnimationFrame(() => pill && delete pill.dataset.instant)
  }
}

let enterTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Mở «cửa sổ vào trang» ~1 giây: hiệu ứng trồi lên / đếm số / vẽ nét CHỈ chạy trong cửa sổ này (CSS bám `html[data-enter]`).
 * Gọi khi mở app và mỗi lần đổi đường dẫn. Ngoài cửa sổ (dữ liệu tự làm mới, React gắn lại danh sách) trang đứng yên —
 * trước đây hiệu ứng chạy lại mỗi lần làm mới làm nút xê dịch dưới con trỏ, bấm trượt.
 */
export function pulseEnter(ms = 1000) {
  if (typeof document === "undefined") return
  const root = document.documentElement
  if (!root.hasAttribute("data-motion")) return
  root.setAttribute("data-enter", "")
  clearTimeout(enterTimer)
  enterTimer = setTimeout(() => root.removeAttribute("data-enter"), ms)
}
const entering = () => document.documentElement.hasAttribute("data-enter")

export function installAppMotion(): () => void {
  if (typeof window === "undefined") return () => {}
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {}
  const root = document.documentElement
  root.setAttribute("data-motion", "")
  pulseEnter()

  // Đếm số cho các ô số đang có, rồi cho mọi ô mới gắn / đổi số sau này.
  document.querySelectorAll(COUNT_SEL).forEach((e) => countUp(e))
  let queued = false
  const syncAll = () => {
    queued = false
    PILLS.forEach(syncPill)
  }
  const queue = () => {
    if (!queued) {
      queued = true
      requestAnimationFrame(syncAll)
    }
  }
  const mo = new MutationObserver((ms) => {
    let layout = false
    for (const m of ms) {
      if (m.type === "childList") {
        layout = true
        m.addedNodes.forEach((n) => {
          if (!(n instanceof Element)) return
          if (!entering()) return // ngoài lúc vào trang: số hiện ngay, không đếm lại
          if (n.matches(COUNT_SEL)) countUp(n)
          n.querySelectorAll(COUNT_SEL).forEach((e) => countUp(e))
        })
      } else if (m.type === "characterData") {
        const el = m.target.parentElement
        if (el && !counting.has(el) && el.matches(COUNT_SEL) && m.oldValue && NUM_RE.test(m.oldValue.trim())) {
          const old = Number.parseInt(m.oldValue.replace(/[.,]/g, ""), 10)
          const now = Number.parseInt((m.target.nodeValue || "").replace(/[.,]/g, ""), 10)
          // Chỉ khi React đổi số (không phải chính bước đếm của mình): đếm tiếp từ số cũ.
          if (now > old && now - old > 1) countUp(el, old)
        }
      } else layout = true
    }
    if (layout) queue()
  })
  mo.observe(document.body, { childList: true, subtree: true, characterData: true, characterDataOldValue: true, attributes: true, attributeFilter: ["class", "aria-current", "data-active", "data-state", "data-collapsible"] })

  // Vệt sáng trên thẻ đi theo con trỏ.
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return
    const card = (e.target as Element | null)?.closest?.(CARD_SEL) as HTMLElement | null
    if (!card) return
    const r = card.getBoundingClientRect()
    card.style.setProperty("--am-x", `${e.clientX - r.left}px`)
    card.style.setProperty("--am-y", `${e.clientY - r.top}px`)
  }
  document.addEventListener("pointermove", onMove, { passive: true })
  addEventListener("resize", queue)
  document.addEventListener("transitionend", queue, true) // thu/mở menu trái xong thì đặt lại nền trượt
  queue()

  return () => {
    mo.disconnect()
    document.removeEventListener("pointermove", onMove)
    removeEventListener("resize", queue)
    document.removeEventListener("transitionend", queue, true)
    document.querySelectorAll(".am-pill").forEach((p) => p.remove())
    document.querySelectorAll("[data-am-on]").forEach((e) => e.removeAttribute("data-am-on"))
    document.querySelectorAll("[data-am-pill-host]").forEach((e) => e.removeAttribute("data-am-pill-host"))
    clearTimeout(enterTimer)
    root.removeAttribute("data-enter")
    root.removeAttribute("data-motion")
  }
}
