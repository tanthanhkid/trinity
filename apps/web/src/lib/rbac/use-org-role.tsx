"use client"

import type { ReactNode } from "react"
import { Loader2, ShieldAlert } from "lucide-react"
import { ROLE_LABELS, type OrgRole } from "@trinity/rbac"
import { useAuth } from "@/hooks/use-auth"
import { useAuthStore } from "@/store/auth"

export interface OrgRoleInfo {
  /** Vai trò trong tổ chức đang chọn; `null` khi chưa đăng nhập / chưa tải `/auth/me`. */
  role: OrgRole | null
  roleLabel: string
  /** Quản trị viên hoặc Chủ sở hữu. */
  isAdmin: boolean
  /** Chủ sở hữu (đúng một người mỗi tổ chức). */
  isOwner: boolean
}

/** Vai trò của tôi trong tổ chức hiện tại. Chưa biết vai trò thì không mở quyền nào (fail-closed). */
export function useOrgRole(): OrgRoleInfo {
  const role = useAuthStore((s) => s.role)
  const isAdmin = useAuthStore((s) => s.isAdmin)
  const isOwner = useAuthStore((s) => s.isOwner)
  return { role, roleLabel: role ? ROLE_LABELS[role] : "", isAdmin, isOwner }
}

/** Ẩn phần giao diện chỉ dành cho Quản trị viên / Chủ sở hữu (Thành viên không thấy). */
export function AdminOnly({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const { isAdmin } = useOrgRole()
  return <>{isAdmin ? children : fallback}</>
}

/** Ẩn phần chỉ dành cho Chủ sở hữu. */
export function OwnerOnly({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const { isOwner } = useOrgRole()
  return <>{isOwner ? children : fallback}</>
}

/** Thông báo thân thiện khi Thành viên mở thẳng một mục chỉ Quản trị viên chỉnh được. */
export function AdminRequired({ title = "Chỉ Quản trị viên chỉnh được mục này" }: { title?: string }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed p-10 text-center text-muted-foreground">
      <ShieldAlert className="size-8 text-amber-500" aria-hidden />
      <p className="font-medium text-foreground">{title}</p>
      <p className="text-sm">Nhờ Quản trị viên hoặc Chủ sở hữu của tổ chức thay đổi giúp bạn.</p>
    </div>
  )
}

/** Cổng cấp trang: Thành viên thấy `AdminRequired`, `children` không được mount (không gọi API bị 403). */
export function AdminGate({ children, owner = false }: { children: ReactNode; owner?: boolean }) {
  const { isAdmin, isOwner } = useOrgRole()
  const { isLoading } = useAuth()
  if (owner ? isOwner : isAdmin) return <>{children}</>
  if (isLoading) {
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="animate-spin" aria-label="Đang tải" />
      </div>
    )
  }
  return <AdminRequired title={owner ? "Chỉ Chủ sở hữu làm được thao tác này" : undefined} />
}
