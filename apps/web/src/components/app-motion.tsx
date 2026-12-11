"use client"

import { useEffect } from "react"
import { installAppMotion } from "@/lib/app-motion"

/** Bật lớp chuyển động (styles/app-motion.css + lib/app-motion.ts) cho mọi trang trong nhóm (dashboard). */
export function AppMotion() {
  useEffect(() => installAppMotion(), [])
  return null
}
