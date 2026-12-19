"use client"

/** Tạo/Sửa board (Admin/Owner). Mọi thành viên thấy mọi board của tổ chức — không còn chọn vai trò được thấy. */
import { useEffect, useId, useState } from "react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { getApiErrorMessage } from "@/lib/api-client"
import { useCreateKanbanBoard, useUpdateKanbanBoard } from "@/hooks/kanban/use-kanban-boards"
import type { KanbanBoard } from "@/types/kanban"

interface KanbanBoardFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  board?: KanbanBoard | null
}

export function KanbanBoardFormDialog({ open, onOpenChange, board }: KanbanBoardFormDialogProps) {
  const isEdit = board != null
  const fid = useId()
  const create = useCreateKanbanBoard()
  const update = useUpdateKanbanBoard()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [cardPrefix, setCardPrefix] = useState("")

  useEffect(() => {
    if (open) {
      setName(board?.name ?? "")
      setDescription(board?.description ?? "")
      setCardPrefix(board?.card_prefix ?? "")
    }
  }, [open, board])

  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error("Tên board không được rỗng")
      return
    }
    const payload = {
      name: trimmed,
      description: description.trim() || null,
      card_prefix: cardPrefix.trim() || null,
    }
    const mutation = isEdit
      ? update.mutateAsync({ id: board!.id, payload })
      : create.mutateAsync(payload)
    mutation
      .then(() => {
        toast.success(isEdit ? "Đã lưu board" : "Đã tạo board")
        onOpenChange(false)
      })
      .catch((err) => toast.error(getApiErrorMessage(err, "Không lưu được board")))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Sửa board" : "Tạo board mới"}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground" htmlFor={`${fid}-name`}>Tên board</label>
            <Input id={`${fid}-name`} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground" htmlFor={`${fid}-desc`}>Mô tả</label>
            <Textarea id={`${fid}-desc`} value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground" htmlFor={`${fid}-prefix`}>
              Tiền tố mã card (vd "CV-")
            </label>
            <Input id={`${fid}-prefix`} value={cardPrefix} onChange={(e) => setCardPrefix(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Huỷ
          </Button>
          <Button onClick={submit} disabled={create.isPending || update.isPending}>
            {isEdit ? "Lưu thay đổi" : "Tạo board"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
