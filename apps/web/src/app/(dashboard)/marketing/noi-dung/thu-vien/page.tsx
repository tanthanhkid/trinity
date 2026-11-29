import { Suspense } from "react"
import { LoadingBlock } from "@/components/ui/loading-block"
import { LibraryPage } from "../../_components/content-pages"

/** Marketing › noi-dung/thu-vien — màn đọc tham số trên URL ⇒ bọc Suspense (bản xuất tĩnh). */
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock count={4} label="Đang tải thư viện…" />}>
      <LibraryPage />
    </Suspense>
  )
}
