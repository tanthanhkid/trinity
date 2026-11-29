"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Building2, Check, LogOut, Plus } from "lucide-react"
import { toast } from "sonner"
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { errorMessage } from "@/lib/error-messages"
import { listMyOrgs, orgKeys, enterOrgSession, switchOrg } from "@/lib/org-api"
import { useAuthStore } from "@/store/auth"
import { useOrgRole } from "@/lib/rbac"
import { CreateOrgDialog, LeaveOrgDialog } from "./org-dialogs"

/**
 * Phần «Tổ chức» trong menu tài khoản (cả sidebar và topbar): tên tổ chức hiện tại, danh sách để chuyển,
 * Tạo tổ chức mới, Rời tổ chức. Hộp thoại đặt ngoài menu (menu đóng thì hộp thoại vẫn sống) — gọi `dialogs` ở cạnh menu.
 */
export function useOrgMenu() {
  const [dialog, setDialog] = useState<"create" | "leave" | null>(null)
  const org = useAuthStore((s) => s.org)
  const dialogs = (
    <>
      {dialog === "create" && <CreateOrgDialog onClose={() => setDialog(null)} />}
      {dialog === "leave" && <LeaveOrgDialog orgName={org?.name ?? "tổ chức này"} onClose={() => setDialog(null)} />}
    </>
  )
  return { setDialog, dialogs }
}

export function OrgMenuItems({ setDialog }: { setDialog: (d: "create" | "leave") => void }) {
  const org = useAuthStore((s) => s.org)
  const storedOrgs = useAuthStore((s) => s.orgs)
  const { isOwner } = useOrgRole()
  const list = useQuery({ queryKey: orgKeys.orgs, queryFn: listMyOrgs, staleTime: 60_000 })
  const orgs = list.data ?? storedOrgs
  if (!org) return null
  async function go(id: number) {
    if (id === org?.id) return
    try {
      enterOrgSession(await switchOrg(id))
    } catch (e) {
      toast.error(errorMessage(e, "Chưa chuyển được tổ chức"))
    }
  }
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="flex items-center gap-2 text-xs">
          <Building2 className="size-3.5" aria-hidden /> <span data-testid="org-current-name" className="truncate">{org.name}</span>
        </DropdownMenuLabel>
        {orgs.length > 1 &&
          orgs.map((o) => (
            <DropdownMenuItem key={o.id} onClick={() => void go(o.id)} className="max-sm:min-h-11">
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
              {o.id === org.id && <Check className="size-4 text-primary" aria-label="Đang dùng" />}
            </DropdownMenuItem>
          ))}
        <DropdownMenuItem onClick={() => setDialog("create")} className="max-sm:min-h-11">
          <Plus className="mr-2 size-4" /> Tạo tổ chức mới
        </DropdownMenuItem>
        {!isOwner && (
          <DropdownMenuItem onClick={() => setDialog("leave")} className="max-sm:min-h-11">
            <LogOut className="mr-2 size-4" /> Rời tổ chức
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  )
}
