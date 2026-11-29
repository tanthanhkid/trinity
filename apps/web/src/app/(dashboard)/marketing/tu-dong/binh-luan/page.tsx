import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { CommentsPage } from "../../_components/tool-pages"

/** Marketing › tu-dong/binh-luan — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải…" />}>
      <CommentsPage />
    </Suspense>
  )
}
