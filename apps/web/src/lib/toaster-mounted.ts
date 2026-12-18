/** Cờ «`<AppToaster />` đã gắn» (gắn một lần, cố định cả phiên ở layout gốc). File nhỏ, KHÔNG import sonner. */
let mounted = false

export function markToasterMounted(): void {
  mounted = true
}

export function isToasterMounted(): boolean {
  return mounted
}
