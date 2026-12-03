"use client"

import { useEffect, useState } from "react"

/** Tab đang chọn: Base UI gắn `data-active`, dải tab bằng link gắn `aria-current="page"`. */
const ACTIVE = '[data-active],[aria-current="page"]'
/** Chừa mép để tab không dính sát cạnh màn (thấy được còn tab kế bên để cuộn). */
const EDGE = 16

/** Cuộn ngang `list` (không cuộn trang) để `item` nằm trọn trong tầm nhìn. Không tràn ⇒ không làm gì. */
export function revealInList(list: HTMLElement, item: HTMLElement): void {
  if (list.scrollWidth <= list.clientWidth) return
  const box = list.getBoundingClientRect()
  const r = item.getBoundingClientRect()
  let dx = 0
  if (r.left < box.left + EDGE) dx = r.left - box.left - EDGE
  else if (r.right > box.right - EDGE) dx = Math.min(r.right - box.right + EDGE, r.left - box.left - EDGE)
  if (dx === 0) return
  const max = list.scrollWidth - list.clientWidth
  list.scrollLeft = Math.max(0, Math.min(max, list.scrollLeft + dx))
}

/**
 * Dải tab cuộn ngang (điện thoại): tab đang chọn tự cuộn vào tầm nhìn khi mở màn, khi đổi tab và khi đổi cỡ màn.
 * Gắn ref trả về (callback ref — phần tử hiện muộn/đổi vẫn bắt được) vào phần tử cuộn (TabsList, `<nav>` của tab trang…).
 */
export function useActiveTabInView<T extends HTMLElement>(): (el: T | null) => void {
  const [list, setList] = useState<T | null>(null)
  useEffect(() => {
    if (!list) return
    let last: { el: HTMLElement; left: number; width: number } | null = null
    /** Tab đang chọn còn nằm trọn trong tầm nhìn (người dùng chưa vuốt nó ra ngoài). */
    let followed = true
    const visible = (item: HTMLElement) => {
      const b = list.getBoundingClientRect(), r = item.getBoundingClientRect()
      return r.left >= b.left - 1 && r.right <= b.right + 1
    }
    const reveal = (force: boolean) => {
      const item = list.querySelector<HTMLElement>(ACTIVE)
      if (!item) return
      const box = { el: item, left: item.offsetLeft, width: item.offsetWidth }
      const changed = !last || last.el !== item
      const moved = !changed && (last!.left !== box.left || last!.width !== box.width)
      last = box
      // Cuộn khi: mở màn / đổi cỡ dải (force), đổi tab, hoặc tab đang chọn bị dời chỗ (tab trước nó ẩn đi…) MÀ người dùng
      // chưa vuốt nó ra ngoài — badge hiện ra lúc đang vuốt xem tab khác thì không kéo dải về.
      if (!force && !changed && !(moved && followed)) return
      revealInList(list, item)
      followed = true
    }
    const onScroll = () => {
      const item = list.querySelector<HTMLElement>(ACTIVE)
      followed = !item || visible(item)
    }
    list.addEventListener("scroll", onScroll, { passive: true })
    reveal(true)
    const mo = new MutationObserver(() => reveal(false))
    mo.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-active", "aria-current"] })
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => reveal(true))
    ro?.observe(list)
    return () => {
      list.removeEventListener("scroll", onScroll)
      mo.disconnect()
      ro?.disconnect()
    }
  }, [list])
  return setList
}
