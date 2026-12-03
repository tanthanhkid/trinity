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
    let last: HTMLElement | null = null
    const reveal = (force: boolean) => {
      const item = list.querySelector<HTMLElement>(ACTIVE)
      // Chỉ cuộn khi tab đang chọn ĐỔI (hoặc mở màn / đổi cỡ): badge số đếm hiện ra không kéo dải về khi người dùng đang vuốt.
      if (!item || (!force && item === last)) return
      last = item
      revealInList(list, item)
    }
    reveal(true)
    const mo = new MutationObserver(() => reveal(false))
    mo.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-active", "aria-current"] })
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => reveal(true))
    ro?.observe(list)
    return () => {
      mo.disconnect()
      ro?.disconnect()
    }
  }, [list])
  return setList
}
