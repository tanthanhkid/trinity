import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { DraftsPage } from "../../_components/content-pages"

/** Marketing › noi-dung/nhap — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải bản nháp…" />}>
      <DraftsPage />
    </Suspense>
  )
}
