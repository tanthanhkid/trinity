import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { ChannelsPage } from "../../_components/content-pages"

/** Marketing › noi-dung/kenh — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải kênh…" />}>
      <ChannelsPage />
    </Suspense>
  )
}
