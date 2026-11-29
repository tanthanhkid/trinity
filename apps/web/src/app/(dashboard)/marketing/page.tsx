import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { MarketingHub } from "./_components/marketing-hub"

/** Marketing — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải Marketing…" />}>
      <MarketingHub />
    </Suspense>
  )
}
