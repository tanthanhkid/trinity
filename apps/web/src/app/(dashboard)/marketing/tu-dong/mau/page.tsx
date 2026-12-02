import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { MauLibrary } from "@/components/fb/mau/mau-library"

/** Tự động › Thư viện mẫu — màn đọc tham số trên URL (`?loai=`, `?mau=`) ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải…" />}>
      <MauLibrary />
    </Suspense>
  )
}
