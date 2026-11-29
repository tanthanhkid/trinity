"use client"

import { Loader2 } from "lucide-react"
import { useRouteParams } from "@/lib/route-params"
import { InviteScreen } from "./_components/invite-screen"

/** `/invite/<token>`: nhận lời mời vào tổ chức. Bản xuất tĩnh chỉ biết token sau khi mount (xem `useRouteParams`). */
export default function InvitePage() {
  const route = useRouteParams<"token">("/invite/:token")
  if (route === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-sm text-muted-foreground" role="status">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> Đang tải...
      </div>
    )
  }
  return <InviteScreen token={decodeURIComponent(route.token ?? "")} />
}
