"use client"

import { PlugZap } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { buttonVariants } from "@/components/ui/button-variants"
import { EmptyState } from "@/components/ui/empty-state"
import { useOrgRole } from "@/lib/rbac"

/**
 * Công cụ marketing cần một kênh đã nối mà chưa có: Quản trị thấy nút dẫn tới Kết nối, Thành viên thấy lời nhắn nhờ Quản trị nối
 * (nối kênh là việc của Quản trị; Thành viên dùng mọi công cụ trên kênh đã nối).
 */
export function NeedChannel({ channel, href, what }: { channel: string; href: string; what: string }) {
  const { isAdmin } = useOrgRole()
  return (
    <EmptyState module="social"
      variant="ax"
      icon={PlugZap}
      title={`Chưa nối ${channel}`}
      message={isAdmin ? `Nối ${channel} ở Kết nối rồi quay lại để ${what}.` : `${what[0].toUpperCase()}${what.slice(1)} cần ${channel} đã nối. Nhờ Quản trị viên của công ty nối ở Kết nối.`}
      action={isAdmin ? <Link href={href} className={buttonVariants({ variant: "ax-primary", size: "ax" })}>Đến Kết nối</Link> : undefined}
    />
  )
}
