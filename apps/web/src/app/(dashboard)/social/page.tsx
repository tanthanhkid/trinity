"use client"

import { Suspense, useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { LoadingBlock } from "@/components/ui/loading-block"
import { legacySocialHref } from "../marketing/_components/marketing-nav"

/** «Đăng đa kênh» cũ đã về Marketing › Nội dung: link cũ (`/social?tab=…`, kết quả OAuth `?social=`) chuyển sang chỗ mới. */
function Redirect() {
  const params = useSearchParams()
  const router = useRouter()
  useEffect(() => {
    router.replace(legacySocialHref(new URLSearchParams(params.toString())))
  }, [params, router])
  return <LoadingBlock count={2} label="Đang chuyển tới Marketing…" />
}

export default function SocialRedirectPage() {
  return (
    <Suspense fallback={<LoadingBlock count={2} label="Đang chuyển tới Marketing…" />}>
      <Redirect />
    </Suspense>
  )
}
