"use client"

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Crown, MoreHorizontal, RefreshCw, UserPlus, X } from "lucide-react"
import { ROLE_LABELS, type OrgRole } from "@trinity/rbac"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { LeaveOrgDialog } from "@/components/org/org-dialogs"
import { errorMessage } from "@/lib/error-messages"
import { useOrgRole } from "@/lib/rbac"
import { useAuthStore } from "@/store/auth"
import {
  inviteMembers,
  invalidateOrgQueries,
  listInvitations,
  listOrgMembers,
  orgKeys,
  parseEmails,
  removeOrgMember,
  resendInvitation,
  revokeInvitation,
  updateOrgMember,
  type InviteResult,
  type OrgInvitation,
  type OrgMember,
} from "@/lib/org-api"

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("vi-VN") : "")
const initials = (name: string) => name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?"

const ROLE_HINT: Record<"admin" | "member", string> = {
  admin: "Mời và xoá thành viên, cài đặt tổ chức, kết nối kênh",
  member: "Làm việc trên toàn bộ dữ liệu, không đổi được cài đặt quan trọng",
}

export function RoleBadge({ role }: { role: OrgRole }) {
  return (
    <Badge variant={role === "member" ? "secondary" : "soft"}>
      {role === "owner" && <Crown className="size-3" aria-hidden />}
      {ROLE_LABELS[role]}
    </Badge>
  )
}

type RowAction = "role" | "remove"

/** Việc Quản trị làm được trên một dòng: không đụng Chủ sở hữu, không tự đổi mình; Quản trị chỉ xử lý Thành viên và Quản trị khác. */
export function memberActions(target: OrgMember, meId: number | undefined, isAdmin: boolean): RowAction[] {
  if (!isAdmin || target.role === "owner" || target.id === meId) return []
  return ["role", "remove"]
}

/** Cài đặt › Thành viên. Quản trị: mời, đổi vai trò, xoá, lời mời chờ. Thành viên: chỉ xem danh sách + Rời tổ chức. */
export function SettingsMembers() {
  const { isAdmin, isOwner } = useOrgRole()
  const meId = useAuthStore((s) => s.user?.id)
  const orgName = useAuthStore((s) => s.org?.name ?? "tổ chức này")
  const [dialog, setDialog] = useState<{ kind: "invite" } | { kind: "leave" } | { kind: RowAction; member: OrgMember } | null>(null)
  const members = useQuery({ queryKey: orgKeys.members, queryFn: listOrgMembers, staleTime: 0 })
  const invites = useQuery({ queryKey: orgKeys.invitations, queryFn: listInvitations, enabled: isAdmin })

  if (members.isLoading) return <div className="rounded-[var(--radius)] border bg-card p-8 text-center text-sm text-muted-foreground">Đang tải...</div>
  if (members.isError || !members.data) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
        <span>Không tải được danh sách thành viên.</span>
        <Button variant="outline" size="sm" onClick={() => members.refetch()}>Thử lại</Button>
      </div>
    )
  }
  const data = members.data
  const pending = (invites.data ?? []).filter((i) => i.status === "pending")
  const used = data.active_count + pending.length
  const full = data.max_users !== null && used >= data.max_users

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground" data-testid="seat-count">
          {data.max_users === null ? `${data.active_count} thành viên` : `${used} / ${data.max_users} chỗ (gồm lời mời đang chờ)`}
        </p>
        <div className="flex gap-2 max-sm:w-full">
          {!isOwner && (
            <Button variant="outline" className="h-11 max-sm:flex-1" onClick={() => setDialog({ kind: "leave" })}>Rời tổ chức</Button>
          )}
          {isAdmin && (
            <Button className="h-11 max-sm:flex-1" disabled={full} onClick={() => setDialog({ kind: "invite" })}>
              <UserPlus className="mr-1.5 size-4" aria-hidden /> Mời thành viên
            </Button>
          )}
        </div>
      </div>
      {isAdmin && full && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Gói hiện tại đã đủ {data.max_users} chỗ. Thu hồi lời mời, xoá bớt thành viên hoặc nâng gói để mời thêm.
        </p>
      )}

      {/* Desktop: bảng */}
      <div className="hidden overflow-hidden rounded-[var(--radius)] border bg-card shadow-[var(--shadow-card)] md:block">
        <table className="w-full text-sm">
          <thead className="border-b text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-full px-4 py-2.5 font-medium">Thành viên</th>
              <th className="whitespace-nowrap px-4 py-2.5 font-medium">Vai trò</th>
              <th className="whitespace-nowrap px-4 py-2.5 font-medium">Ngày tham gia</th>
              <th className="w-12 px-2 py-2.5"><span className="sr-only">Thao tác</span></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {data.members.map((m) => (
              <tr key={m.id} data-testid="member-row">
                {/* max-w-0 + w-full: cột tên co lại cho `truncate` cắt email dài, bảng không vượt khung (1024px mở menu từng tràn ngang). */}
                <td className="w-full max-w-0 px-4 py-3"><MemberIdentity m={m} self={m.id === meId} /></td>
                <td className="whitespace-nowrap px-4 py-3"><RoleBadge role={m.role} />{m.status === "locked" && <Badge variant="destructive" className="ml-1.5">Tạm khoá</Badge>}</td>
                <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{fmtDate(m.joined_at)}</td>
                <td className="px-2 py-3 text-right"><RowMenu m={m} meId={meId} isAdmin={isAdmin} onPick={(kind) => setDialog({ kind, member: m })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Điện thoại: thẻ */}
      <ul className="space-y-2 md:hidden">
        {data.members.map((m) => (
          <li key={m.id} data-testid="member-card" className="flex items-center gap-3 rounded-[var(--radius)] border bg-card p-3 shadow-[var(--shadow-card)]">
            <div className="min-w-0 flex-1">
              <MemberIdentity m={m} self={m.id === meId} />
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <RoleBadge role={m.role} />
                {m.status === "locked" && <Badge variant="destructive">Tạm khoá</Badge>}
                <span>Tham gia {fmtDate(m.joined_at)}</span>
              </div>
            </div>
            <RowMenu m={m} meId={meId} isAdmin={isAdmin} onPick={(kind) => setDialog({ kind, member: m })} />
          </li>
        ))}
      </ul>

      {isAdmin && <PendingInvites invites={pending} loading={invites.isLoading} />}

      {dialog?.kind === "invite" && <InviteDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "leave" && <LeaveOrgDialog orgName={orgName} onClose={() => setDialog(null)} />}
      {dialog?.kind === "role" && <ChangeRoleDialog member={dialog.member} onClose={() => setDialog(null)} />}
      {dialog?.kind === "remove" && (
        <RemoveMemberDialog member={dialog.member} candidates={data.members} meId={meId} onClose={() => setDialog(null)} />
      )}
    </div>
  )
}

function MemberIdentity({ m, self }: { m: OrgMember; self: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar className="size-9">
        <AvatarImage src={m.avatar_url ?? undefined} alt="" />
        <AvatarFallback>{initials(m.full_name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <div className="truncate font-medium">{m.full_name}{self && <span className="ml-1 text-xs font-normal text-muted-foreground">(bạn)</span>}</div>
        {m.email && <div className="truncate text-xs text-muted-foreground">{m.email}</div>}
      </div>
    </div>
  )
}

function RowMenu({ m, meId, isAdmin, onPick }: { m: OrgMember; meId: number | undefined; isAdmin: boolean; onPick: (a: RowAction) => void }) {
  const actions = memberActions(m, meId, isAdmin)
  if (actions.length === 0) return <span className="inline-block size-10" aria-hidden />
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="icon" variant="ghost" type="button" aria-label={`Thao tác với ${m.full_name}`} className="size-10" />}>
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.includes("role") && <DropdownMenuItem className="max-sm:min-h-11" onClick={() => onPick("role")}>Đổi vai trò</DropdownMenuItem>}
        {actions.includes("remove") && <DropdownMenuItem variant="destructive" className="max-sm:min-h-11" onClick={() => onPick("remove")}>Xoá khỏi tổ chức</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PendingInvites({ invites, loading }: { invites: OrgInvitation[]; loading: boolean }) {
  const qc = useQueryClient()
  const refresh = () => void qc.invalidateQueries({ queryKey: orgKeys.invitations })
  const revoke = useMutation({
    mutationFn: (id: number) => revokeInvitation(id),
    onSuccess: () => {
      toast.success("Đã thu hồi lời mời")
      refresh()
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa thu hồi được lời mời")),
  })
  const resend = useMutation({
    mutationFn: (id: number) => resendInvitation(id),
    onSuccess: () => {
      toast.success("Đã gửi lại lời mời, link cũ hết dùng")
      refresh()
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa gửi lại được lời mời")),
  })
  if (loading || invites.length === 0) return null
  return (
    <section aria-label="Lời mời đang chờ" className="space-y-2">
      <h3 className="text-sm font-semibold">Lời mời đang chờ ({invites.length})</h3>
      <ul className="divide-y rounded-[var(--radius)] border bg-card shadow-[var(--shadow-card)]">
        {invites.map((i) => (
          <li key={i.id} data-testid="invite-row" className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{i.email}</div>
              <div className="text-xs text-muted-foreground">{ROLE_LABELS[i.role]} · hết hạn {fmtDate(i.expires_at)}</div>
            </div>
            <Button variant="outline" size="sm" className="h-10" disabled={resend.isPending} onClick={() => resend.mutate(i.id)}>
              <RefreshCw className="mr-1.5 size-3.5" aria-hidden /> Gửi lại
            </Button>
            <Button variant="ghost" size="sm" className="h-10" aria-label={`Thu hồi lời mời ${i.email}`} disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}>
              <X className="mr-1 size-3.5" aria-hidden /> Thu hồi
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function RolePicker({ value, onChange, name }: { value: "admin" | "member"; onChange: (r: "admin" | "member") => void; name: string }) {
  return (
    <div role="radiogroup" aria-label="Vai trò" className="space-y-2">
      {(["member", "admin"] as const).map((r) => (
        <label key={r} className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary">
          <input type="radio" name={name} className="mt-1" checked={value === r} onChange={() => onChange(r)} />
          <span>
            <span className="font-medium">{ROLE_LABELS[r]}</span>
            <span className="block text-xs text-muted-foreground">{ROLE_HINT[r]}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

export function InviteDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [raw, setRaw] = useState("")
  const [role, setRole] = useState<"admin" | "member">("member")
  const [result, setResult] = useState<InviteResult | null>(null)
  const emails = parseEmails(raw)
  const send = useMutation({
    mutationFn: () => inviteMembers(emails, role),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: orgKeys.invitations })
      setResult(res)
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa gửi được lời mời")),
  })
  async function copy(path: string) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`)
      toast.success("Đã chép link mời")
    } catch {
      toast.error("Không chép được, hãy chọn và chép link thủ công")
    }
  }
  if (result) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{result.invited.length > 0 ? "Đã tạo lời mời" : "Chưa gửi được lời mời"}</DialogTitle>
            <DialogDescription>Link mời có hạn 7 ngày, dùng một lần và chỉ nhận được bằng đúng email được mời.</DialogDescription>
          </DialogHeader>
          {result.invited.length > 0 && (
            <ul className="divide-y rounded-md border" data-testid="invite-result">
              {result.invited.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium">{i.email}</span>
                  <span className="text-xs text-muted-foreground">{i.email_sent ? "Đã gửi thư" : "Chưa gửi được thư"}</span>
                  <Button variant="outline" size="sm" className="h-9" onClick={() => void copy(i.path)}>Chép link</Button>
                </li>
              ))}
            </ul>
          )}
          {result.errors.length > 0 && (
            <ul role="alert" className="space-y-1 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {result.errors.map((e) => <li key={e.email}><b>{e.email}</b>: {e.error}</li>)}
            </ul>
          )}
          <DialogFooter>
            <Button className="h-11" onClick={onClose}>Xong</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mời thành viên</DialogTitle>
          <DialogDescription>Nhập một hoặc nhiều email, ngăn cách bằng dấu phẩy hoặc xuống dòng. Link mời có hạn 7 ngày.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="invite-emails">Email</Label>
          <Textarea id="invite-emails" value={raw} onChange={(e) => setRaw(e.target.value)} rows={4} placeholder={"an@congty.vn, binh@congty.vn"} autoFocus />
          {emails.length > 0 && <p className="text-xs text-muted-foreground">{emails.length} email</p>}
        </div>
        <RolePicker value={role} onChange={setRole} name="invite-role" />
        <DialogFooter>
          <Button variant="outline" className="h-11" disabled={send.isPending} onClick={onClose}>Huỷ</Button>
          <Button className="h-11" disabled={emails.length === 0 || send.isPending} onClick={() => send.mutate()}>
            {send.isPending ? "Đang gửi..." : emails.length > 1 ? `Gửi ${emails.length} lời mời` : "Gửi lời mời"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ChangeRoleDialog({ member, onClose }: { member: OrgMember; onClose: () => void }) {
  const qc = useQueryClient()
  const [role, setRole] = useState<"admin" | "member">(member.role === "admin" ? "admin" : "member")
  const save = useMutation({
    mutationFn: () => updateOrgMember(member.id, { role }),
    onSuccess: () => {
      toast.success(`Đã đổi vai trò của ${member.full_name}`)
      invalidateOrgQueries(qc)
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa đổi được vai trò")),
  })
  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Đổi vai trò</DialogTitle>
          <DialogDescription>{member.full_name}</DialogDescription>
        </DialogHeader>
        <RolePicker value={role} onChange={setRole} name="member-role" />
        <DialogFooter>
          <Button variant="outline" className="h-11" onClick={onClose}>Huỷ</Button>
          <Button className="h-11" disabled={save.isPending || role === member.role} onClick={() => save.mutate()}>
            {save.isPending ? "Đang lưu..." : "Lưu"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RemoveMemberDialog({ member, candidates, meId, onClose }: { member: OrgMember; candidates: OrgMember[]; meId: number | undefined; onClose: () => void }) {
  const qc = useQueryClient()
  const options = candidates.filter((c) => c.status === "active" && c.id !== member.id)
  const [to, setTo] = useState<number | null>(options.find((o) => o.id === meId)?.id ?? options[0]?.id ?? null)
  const remove = useMutation({
    mutationFn: () => removeOrgMember(member.id, to as number),
    onSuccess: () => {
      toast.success(`Đã xoá ${member.full_name} khỏi tổ chức`)
      invalidateOrgQueries(qc)
      void qc.invalidateQueries({ queryKey: orgKeys.invitations })
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e, "Chưa xoá được thành viên")),
  })
  return (
    <Dialog open onOpenChange={(o) => !o && !remove.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Xoá khỏi tổ chức</DialogTitle>
          <DialogDescription>
            {member.full_name} sẽ không vào được tổ chức nữa. Khách, deal, việc kanban và bản ghi đang giao cho họ chuyển sang người bạn chọn.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="member-reassign">Chuyển dữ liệu cho</Label>
          <select id="member-reassign" value={to ?? ""} onChange={(e) => setTo(e.target.value ? Number(e.target.value) : null)} className="h-11 w-full rounded-md border bg-background px-3 text-sm">
            {options.map((o) => <option key={o.id} value={o.id}>{o.full_name}{o.id === meId ? " (bạn)" : ""}</option>)}
          </select>
        </div>
        <DialogFooter>
          <Button variant="outline" className="h-11" disabled={remove.isPending} onClick={onClose}>Huỷ</Button>
          <Button variant="destructive" className="h-11" disabled={to === null || remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending ? "Đang xoá..." : "Xoá thành viên"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
