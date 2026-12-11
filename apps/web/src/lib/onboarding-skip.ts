import { useSyncExternalStore } from "react"

/**
 * Bước hướng dẫn «Bắt đầu» người dùng chọn BỎ QUA (lưu trên máy này). Bỏ qua tính như xong khi xét «đã xong hết»
 * để ẩn mục Bắt đầu khỏi menu — bước do quản trị viên làm thì người thường vẫn đi hết được hướng dẫn.
 */
const KEY = "trinity:onboarding-skipped"
const EVT = "trinity:onboarding-skipped"
const EMPTY: readonly string[] = []
let cache: { raw: string | null; val: readonly string[] } = { raw: null, val: EMPTY }

function store(): Storage | null {
  try {
    const ls = typeof window !== "undefined" ? window.localStorage : null
    return ls && typeof ls.getItem === "function" ? ls : null
  } catch { return null }
}

function read(): readonly string[] {
  const ls = store()
  if (!ls) return EMPTY
  const raw = ls.getItem(KEY)
  if (raw === cache.raw) return cache.val
  let val: readonly string[] = EMPTY
  try {
    const p = raw ? JSON.parse(raw) : []
    if (Array.isArray(p)) val = p.filter((x): x is string => typeof x === "string")
  } catch { /* hỏng thì coi như chưa bỏ qua gì */ }
  cache = { raw, val }
  return val
}

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb)
  window.addEventListener(EVT, cb)
  return () => { window.removeEventListener("storage", cb); window.removeEventListener(EVT, cb) }
}

export function setOnboardingSkipped(key: string, skipped: boolean) {
  const cur = new Set(read())
  if (skipped) cur.add(key)
  else cur.delete(key)
  store()?.setItem(KEY, JSON.stringify([...cur]))
  window.dispatchEvent(new Event(EVT))
}

export function useOnboardingSkipped(): readonly string[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY)
}
