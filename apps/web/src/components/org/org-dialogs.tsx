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
import { createOrg, enterNoOrgSession, enterOrgSession, exitOrgKeepingSession, leaveOrg } from "@/lib/org-api"
import type { LoginResult } from "@/lib/auth-api"

/** «Tạo tổ chức mới»: nhập tên → tạo (tôi là Chủ sở hữu) → vào luôn tổ chức đó. */
export function CreateOrgDialog({ onClose, create: createFn = createOrg }: { onClose: () => void; create?: (name: string) => Promise<LoginResult> }) {
  const [name, setName] = useState("")
  const create = useMutation({
    mutationFn: () => createFn(name.trim()),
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

/** «Rời tổ chức»: phiên của tổ chức này bị thu hồi ngay ở máy chủ, nên xin sẵn phiên của tổ chức kế rồi vào đó (hết tổ chức thì sang màn «Chưa có công ty»). */
export function LeaveOrgDialog({ orgName, onClose }: { orgName: string; onClose: () => void }) {
  const clearAuth = useAuthStore((s) => s.clearAuth)
  const orgId = useAuthStore((s) => s.org?.id)
  const leave = useMutation({
    mutationFn: () => exitOrgKeepingSession(orgId, leaveOrg),
    onSuccess: async (next) => {
      toast.success("Đã rời tổ chức")
      await finishOrgExit(next, clearAuth)
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa rời được tổ chức")),
  })
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && !leave.isPending && onClose()}
      title="Rời tổ chức"
      description={<>Bạn sẽ không còn truy cập được <b>{orgName}</b>. Muốn quay lại, bạn cần được quản trị công ty mời lại (hoặc nhận lời mời đang chờ). Tài khoản của bạn vẫn còn: bạn có thể tạo công ty mới nếu gói còn chỗ.</>}
      confirmLabel="Rời tổ chức"
      pending={leave.isPending}
      onConfirm={() => leave.mutate()}
    />
  )
}

/** Có phiên của tổ chức kế ⇒ vào thẳng đó; không còn tổ chức nào ⇒ màn «Chưa có công ty» (không đăng xuất); không được thì về đăng nhập. */
export async function finishOrgExit(next: LoginResult | null, clearAuth: () => void): Promise<void> {
  if (next) {
    enterOrgSession(next)
    return
  }
  if (await enterNoOrgSession()) return
  await endSessionAfterOrgExit(clearAuth)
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
