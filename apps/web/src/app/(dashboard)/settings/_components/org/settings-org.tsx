"use client"

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Building2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { errorMessage } from "@/lib/error-messages"
import { useOrgRole } from "@/lib/rbac"
import { useAuthStore } from "@/store/auth"
import { finishOrgExit } from "@/components/org/org-dialogs"
import {
  deleteOrg,
  exitOrgKeepingSession,
  getOrg,
  invalidateOrgQueries,
  listOrgMembers,
  orgKeys,
  transferOwner,
  updateOrg,
  type OrgDetail,
} from "@/lib/org-api"
import { SettingsServicePlan } from "./settings-service-plan"

/** Cài đặt › Tổ chức: Quản trị sửa tên/logo, Thành viên chỉ xem; vùng nguy hiểm chỉ Chủ sở hữu. */
export function SettingsOrg() {
  const { isAdmin, isOwner } = useOrgRole()
  const org = useQuery({ queryKey: orgKeys.org, queryFn: getOrg })
  if (org.isLoading) return <div className="rounded-[var(--radius)] border bg-card p-8 text-center text-sm text-muted-foreground">Đang tải...</div>
  if (org.isError || !org.data) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
        <span>Không tải được thông tin tổ chức.</span>
        <Button variant="outline" size="sm" onClick={() => org.refetch()}>Thử lại</Button>
      </div>
    )
  }
  return (
    <div className="space-y-6">
      <OrgInfoCard org={org.data} editable={isAdmin} />
      {org.data.service_plan && <SettingsServicePlan plan={org.data.service_plan} />}
      {isOwner && <DangerZone org={org.data} />}
    </div>
  )
}

function OrgInfoCard({ org, editable }: { org: OrgDetail; editable: boolean }) {
  const qc = useQueryClient()
  const [name, setName] = useState(org.name)
  const [logo, setLogo] = useState(org.logo_url ?? "")
  const dirty = name.trim() !== org.name || logo.trim() !== (org.logo_url ?? "")
  const save = useMutation({
    mutationFn: () => updateOrg({ name: name.trim(), logo_url: logo.trim() || null }),
    onSuccess: () => {
      toast.success("Đã lưu thông tin tổ chức")
      void qc.invalidateQueries({ queryKey: orgKeys.org })
      void qc.invalidateQueries({ queryKey: ["auth", "me"] })
      void qc.invalidateQueries({ queryKey: orgKeys.orgs })
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa lưu được thông tin tổ chức")),
  })
  return (
    <section aria-label="Thông tin tổ chức" className="space-y-5 rounded-[var(--radius)] border bg-card p-5 shadow-[var(--shadow-card)]">
      <div className="flex items-center gap-4">
        <Avatar className="!size-16">
          <AvatarImage src={(editable ? logo.trim() : org.logo_url) || undefined} alt="" />
          <AvatarFallback className="text-lg"><Building2 className="size-6" aria-hidden /></AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="truncate text-base font-semibold">{org.name}</p>
          <p className="text-sm text-muted-foreground">{org.member_count} thành viên · Vai trò của bạn: {org.role_name}</p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="org-name">Tên tổ chức</Label>
        <Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} readOnly={!editable} disabled={!editable} maxLength={200} className="h-11" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="org-logo">Logo (địa chỉ ảnh)</Label>
        <Input id="org-logo" value={logo} onChange={(e) => setLogo(e.target.value)} readOnly={!editable} disabled={!editable} placeholder="https://…/logo.png" className="h-11" />
      </div>
      {editable ? (
        <div className="flex justify-end">
          <Button className="h-11" disabled={!dirty || name.trim().length < 2 || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Đang lưu..." : "Lưu thay đổi"}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="org-readonly-note">Chỉ Quản trị viên chỉnh được thông tin tổ chức.</p>
      )}
    </section>
  )
}

function DangerZone({ org }: { org: OrgDetail }) {
  const [dialog, setDialog] = useState<"transfer" | "delete" | null>(null)
  return (
    <section aria-label="Vùng nguy hiểm" className="space-y-3 rounded-[var(--radius)] border border-destructive/40 bg-card p-5">
      <h3 className="text-sm font-semibold text-destructive">Vùng nguy hiểm (chỉ Chủ sở hữu)</h3>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Chuyển quyền chủ sở hữu</p>
          <p className="text-sm text-muted-foreground">Người nhận thành Chủ sở hữu, bạn trở thành Quản trị viên.</p>
        </div>
        <Button variant="outline" className="h-11 max-sm:w-full" onClick={() => setDialog("transfer")}>Chuyển quyền chủ</Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Xoá tổ chức</p>
          <p className="text-sm text-muted-foreground">Mọi thành viên mất quyền truy cập ngay. Dữ liệu được giữ lại ở máy chủ.</p>
        </div>
        <Button variant="destructive" className="h-11 max-sm:w-full" onClick={() => setDialog("delete")}>Xoá tổ chức</Button>
      </div>
      {dialog === "transfer" && <TransferDialog onClose={() => setDialog(null)} />}
      {dialog === "delete" && <DeleteOrgDialog org={org} onClose={() => setDialog(null)} />}
    </section>
  )
}

function TransferDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const me = useAuthStore((s) => s.user?.id)
  const members = useQuery({ queryKey: orgKeys.members, queryFn: listOrgMembers, staleTime: 0 })
  const options = (members.data?.members ?? []).filter((m) => m.status === "active" && m.id !== me)
  const [to, setTo] = useState<number | null>(null)
  const [confirming, setConfirming] = useState(false)
  const target = options.find((o) => o.id === to)
  const go = useMutation({
    mutationFn: () => transferOwner(to as number),
    onSuccess: () => {
      toast.success(`${target?.full_name ?? "Người nhận"} là Chủ sở hữu mới`)
      invalidateOrgQueries(qc)
      onClose()
      window.location.reload()
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa chuyển được quyền chủ")),
  })
  if (confirming && target) {
    return (
      <ConfirmDialog
        open
        onOpenChange={(o) => !o && !go.isPending && onClose()}
        tone="default"
        title="Chuyển quyền Chủ sở hữu"
        description={<>Chuyển quyền chủ cho <b>{target.full_name}</b>? Bạn vẫn là Quản trị viên nhưng không còn chuyển hay xoá được tổ chức.</>}
        confirmLabel="Chuyển quyền chủ"
        pending={go.isPending}
        onConfirm={() => go.mutate()}
      />
    )
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Chuyển quyền chủ sở hữu</DialogTitle>
          <DialogDescription>Chọn thành viên sẽ trở thành Chủ sở hữu mới.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="transfer-to">Chủ sở hữu mới</Label>
          <select id="transfer-to" value={to ?? ""} onChange={(e) => setTo(e.target.value ? Number(e.target.value) : null)} className="h-11 w-full rounded-md border bg-background px-3 text-sm">
            <option value="">Chọn thành viên…</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.full_name}{o.email ? ` (${o.email})` : ""}</option>)}
          </select>
          {members.isSuccess && options.length === 0 && <p className="text-sm text-muted-foreground">Chưa có thành viên nào khác. Hãy mời thêm người trước.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" className="h-11" onClick={onClose}>Huỷ</Button>
          <Button className="h-11" disabled={to === null} onClick={() => setConfirming(true)}>Tiếp tục</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteOrgDialog({ org, onClose }: { org: OrgDetail; onClose: () => void }) {
  const clearAuth = useAuthStore((s) => s.clearAuth)
  const [typed, setTyped] = useState("")
  const del = useMutation({
    mutationFn: () => exitOrgKeepingSession(org.id, () => deleteOrg(typed.trim())),
    onSuccess: async (next) => {
      toast.success("Đã xoá tổ chức")
      await finishOrgExit(next, clearAuth)
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa xoá được tổ chức")),
  })
  const ok = typed.trim() === org.name
  return (
    <Dialog open onOpenChange={(o) => !o && !del.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Xoá tổ chức</DialogTitle>
          <DialogDescription>Mọi thành viên mất quyền truy cập ngay. Gõ đúng tên <b>{org.name}</b> để xác nhận.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="org-delete-confirm">Tên tổ chức</Label>
          <Input id="org-delete-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="h-11" />
        </div>
        <DialogFooter>
          <Button variant="outline" className="h-11" disabled={del.isPending} onClick={onClose}>Huỷ</Button>
          <Button variant="destructive" className="h-11" disabled={!ok || del.isPending} onClick={() => del.mutate()}>
            {del.isPending ? "Đang xoá..." : "Xoá tổ chức"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
