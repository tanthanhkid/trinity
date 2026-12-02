"use client"

import { useCallback, useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { showUndoToast } from "@/components/ui/undo-toast"
import { useSocialMutations } from "@/hooks/use-social"
import { useCommentRuleMutations, useMessageFlowMutations, type FacebookPageView } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { apiErrorMessage } from "@/app/(dashboard)/settings/_components/integrations/webhook-types"
import { pageUsable } from "./mau-ui"
import { buildComment, buildDrafts, buildFlow, commentProblem, flowInputProblem } from "./mau-build"
import type { Mau, MauValues } from "./mau-data"

/**
 * «Dùng mẫu này»: tạo THẬT qua API hiện có rồi mở trang đích với bản vừa tạo được chọn —
 *  - luật bình luận ở Chạy thử (chưa gửi gì lên Facebook), kịch bản ở trạng thái Tắt, lịch đăng là 3 bài NHÁP (không đăng);
 *  - toast có Hoàn tác = xoá chính bản vừa tạo.
 * Tạo bằng cú bấm (không đọc tham số URL) để tải lại trang không tạo trùng.
 */
export function useApplyMau() {
  const router = useRouter()
  const rules = useCommentRuleMutations()
  const flows = useMessageFlowMutations()
  const social = useSocialMutations()
  const [pending, setPending] = useState(false)

  const apply = useCallback(
    async (m: Mau, v: MauValues, page: FacebookPageView | null) => {
      if (m.loai !== "ld" && !pageUsable(page)) {
        toast.error("Chọn một Fanpage đang bật ở thanh bên trước khi dùng mẫu")
        return
      }
      setPending(true)
      try {
        if (m.loai === "bl") {
          const body = buildComment(m, v, (page as FacebookPageView).page_id)
          // Mẫu luôn có từ khoá: luật không từ khoá sẽ trả lời MỌI bình luận.
          const problem = body.keywords.length ? commentProblem(body) : "Nhập ít nhất một từ khoá cho luật"
          if (problem) return void toast.error(problem)
          const r = await rules.create.mutateAsync(body)
          router.push(`/marketing/tu-dong/binh-luan?luat=${r.id}`)
          showUndoToast(`Đã tạo «${r.name}» ở Chạy thử — chưa gửi cho khách thật`, {
            onUndo: () => void rules.remove.mutateAsync(r.id).then(() => toast.success("Đã hoàn tác"), (e) => toast.error(apiErrorMessage(e, "Không hoàn tác được"))),
          })
        } else if (m.loai === "kb") {
          const body = buildFlow(m, v, (page as FacebookPageView).page_id)
          const problem = flowInputProblem(body)
          if (problem) return void toast.error(problem)
          const f = await flows.create.mutateAsync(body)
          router.push(`/marketing/tu-dong/kich-ban?kich-ban=${f.id}`)
          showUndoToast(`Đã tạo «${f.name}» — đang tắt, chạy thử rồi bật khi thấy ổn`, {
            onUndo: () => void flows.remove.mutateAsync(f.id).then(() => toast.success("Đã hoàn tác"), (e) => toast.error(apiErrorMessage(e, "Không hoàn tác được"))),
          })
        } else {
          const bodies = buildDrafts(m, v, new Date())
          const ids: number[] = []
          let error: unknown = null
          for (const body of bodies) {
            try {
              ids.push((await social.saveDraft.mutateAsync({ body })).id)
            } catch (e) {
              error = e
              break
            }
          }
          if (!ids.length) throw error
          const undo = () => {
            void Promise.all(ids.map((id) => social.deleteDraft.mutateAsync(id))).then(() => toast.success("Đã hoàn tác"), (e) => toast.error(apiErrorMessage(e, "Không xoá được bài nháp")))
          }
          router.push("/marketing/noi-dung/nhap")
          showUndoToast(
            error
              ? `Chỉ tạo được ${ids.length}/${bodies.length} bài nháp: ${apiErrorMessage(error, "lỗi máy chủ")}`
              : `Đã tạo ${ids.length} bài nháp — bài chỉ lên Fanpage khi bạn duyệt`,
            { onUndo: undo },
          )
        }
      } catch (e) {
        toast.error(apiErrorMessage(e, "Không tạo được từ mẫu"))
      } finally {
        setPending(false)
      }
    },
    [router, rules.create, rules.remove, flows.create, flows.remove, social.saveDraft, social.deleteDraft],
  )
  return { apply, pending }
}
