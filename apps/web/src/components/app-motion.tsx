"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { installAppMotion, pulseEnter } from "@/lib/app-motion"

/** Bật lớp chuyển động (styles/app-motion.css + lib/app-motion.ts) cho mọi trang trong nhóm (dashboard).
 *  Hiệu ứng vào trang chỉ chạy ngay sau khi đổi trang (`pulseEnter`), không chạy lại khi dữ liệu tự làm mới. */
export function AppMotion() {
  const pathname = usePathname()
  useEffect(() => installAppMotion(), [])
  useEffect(() => { pulseEnter() }, [pathname])
  return null
}
