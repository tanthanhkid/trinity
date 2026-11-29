import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { CustomersBySourcePage } from "../../_components/tool-pages"

/** Marketing › hieu-qua/khach — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải…" />}>
      <CustomersBySourcePage />
    </Suspense>
  )
}
