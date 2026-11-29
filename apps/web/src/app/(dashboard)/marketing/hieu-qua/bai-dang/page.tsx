import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { StatsPage } from "../../_components/content-pages"

/** Marketing › hieu-qua/bai-dang — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải thống kê…" />}>
      <StatsPage />
    </Suspense>
  )
}
