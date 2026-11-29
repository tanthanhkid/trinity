"use client"

import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { errorMessage } from "@/lib/error-messages"
import { logout } from "@/lib/auth-api"
import { useAuthStore } from "@/store/auth"
import { createOrg, enterOrgSession, leaveOrg } from "@/lib/org-api"

/** «Tạo tổ chức mới»: nhập tên → tạo (tôi là Chủ sở hữu) → vào luôn tổ chức đó. */
export function CreateOrgDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("")
  const create = useMutation({
    mutationFn: () => createOrg(name.trim()),
    onSuccess: (res) => enterOrgSession(res),
    onError: (e) => toast.error(errorMessage(e, "Chưa tạo được tổ chức")),
  })
  const valid = name.trim().length >= 2
  return (
    <Dialog open onOpenChange={(o) => !o && !create.isPending && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (valid && !create.isPending) create.mutate()
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>Tạo tổ chức mới</DialogTitle>
            <DialogDescription>Bạn là Chủ sở hữu của tổ chức mới. Dữ liệu của các tổ chức tách biệt hoàn toàn.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="new-org-name">Tên tổ chức</Label>
            <Input id="new-org-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Cửa hàng An" maxLength={200} autoFocus className="h-11" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={create.isPending} onClick={onClose}>Huỷ</Button>
            <Button type="submit" className="h-11" disabled={!valid || create.isPending}>{create.isPending ? "Đang tạo..." : "Tạo tổ chức"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** «Rời tổ chức»: phiên của tổ chức này bị thu hồi ngay ở máy chủ, nên đăng xuất rồi đăng nhập lại (vào tổ chức còn lại). */
export function LeaveOrgDialog({ orgName, onClose }: { orgName: string; onClose: () => void }) {
  const clearAuth = useAuthStore((s) => s.clearAuth)
  const leave = useMutation({
    mutationFn: () => leaveOrg(),
    onSuccess: async () => {
      toast.success("Đã rời tổ chức")
      await endSessionAfterOrgExit(clearAuth)
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa rời được tổ chức")),
  })
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && !leave.isPending && onClose()}
      title="Rời tổ chức"
      description={<>Bạn sẽ không còn truy cập được <b>{orgName}</b>. Muốn quay lại phải nhờ Quản trị viên mời lại.</>}
      confirmLabel="Rời tổ chức"
      pending={leave.isPending}
      onConfirm={() => leave.mutate()}
    />
  )
}

/** Sau khi rời/xoá tổ chức, token cũ đã bị thu hồi: dọn phiên ở máy (bỏ qua lỗi 401 của logout) rồi về trang đăng nhập. */
export async function endSessionAfterOrgExit(clearAuth: () => void): Promise<void> {
  try {
    await logout(clearAuth)
  } catch {
    clearAuth()
  }
  window.location.assign("/login")
}
