"use client"

import { Check, ChevronsUpDown, PlugZap } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { fanpageNeedsReconnect, useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { useAuthStore } from "@/store/auth"
import { cn } from "@/lib/utils"

/** Hai chữ đầu tên Page — ô đại diện nhỏ (không tải ảnh Page). */
export function fanpageInitials(name: string): string {
  const words = name.replace(/[–—\-|·]/g, " ").split(/\s+/).filter(Boolean)
  return (words.slice(0, 2).map((w) => w[0]).join("") || "?").toUpperCase()
}

function PageAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-8 flex-none place-items-center rounded-lg bg-[var(--color-app-primary-soft,#e9f1f8)] text-xs font-semibold text-[var(--color-app-primary-ink,#275981)]",
        className,
      )}
    >
      {fanpageInitials(name)}
    </span>
  )
}

/**
 * Fanpage đang làm việc — ô ở đầu thanh bên (thiết kế 12/2026). Bấm mở danh sách Page (Page mất quyền ghi đỏ),
 * dấu ✓ ở Page đang chọn, cuối danh sách «Quản lý Fanpage» → Kết nối. Đây là nơi DUY NHẤT chọn Page; các màn đọc
 * `useCurrentFanpage()`. Chưa nối Page nào ⇒ nút «Nối Fanpage». Không có quyền xem Page ⇒ không hiện.
 */
export function FanpageSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const { enabled, pages, current, setCurrent, isLoading } = useCurrentFanpage()
  const orgName = useAuthStore((s) => s.org?.name)
  if (!enabled || isLoading) return null

  if (!current) {
    return (
      <div className="px-0.5 pb-2 group-data-[collapsible=icon]:px-0">
        <Link
          href="/connections?muc=facebook"
          onClick={onNavigate}
          className="flex h-11 items-center gap-2 rounded-lg border border-dashed border-[var(--color-app-sidebar-edge)] px-3 text-sm font-medium text-foreground hover:bg-[var(--color-app-surface-2)] group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          <PlugZap className="size-4 flex-none" aria-hidden />
          <span className="truncate group-data-[collapsible=icon]:hidden">Nối Fanpage</span>
        </Link>
      </div>
    )
  }

  return (
    <div className="px-0.5 pb-2 group-data-[collapsible=icon]:px-0" data-slot="fanpage-switcher">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={`Fanpage đang chọn: ${current.name}. Bấm để đổi Fanpage`}
              className="flex min-h-12 w-full items-center gap-2.5 rounded-lg border border-[var(--color-app-line)] bg-card px-2 py-1.5 text-left shadow-[var(--shadow-card)] transition-colors hover:bg-[var(--color-app-surface-2)] group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0 group-data-[collapsible=icon]:shadow-none"
            />
          }
        >
          <PageAvatar name={current.name} />
          <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
            <b className="block truncate text-sm leading-tight font-semibold text-foreground">{current.name}</b>
            <small className="block truncate text-xs leading-tight text-muted-foreground">
              {orgName ? `${orgName} · Đổi` : "Đổi Fanpage"}
            </small>
          </span>
          <ChevronsUpDown className="size-4 flex-none text-muted-foreground group-data-[collapsible=icon]:hidden" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          {/* Base UI: GroupLabel bắt buộc nằm trong Group, thiếu thì mở menu là văng lỗi #31 (issue #731). */}
          <DropdownMenuGroup>
          <DropdownMenuLabel>Fanpage</DropdownMenuLabel>
          {pages.map((p) => {
            const broken = fanpageNeedsReconnect(p)
            const selected = p.page_id === current.page_id
            return (
              <DropdownMenuItem
                key={p.page_id}
                onClick={() => setCurrent(p.page_id)}
                aria-current={selected ? "true" : undefined}
                className="min-h-11 gap-2.5"
              >
                <PageAvatar name={p.name} />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-sm font-medium">{p.name}</b>
                  {broken ? (
                    <span className="block text-xs text-destructive">Mất quyền, cần nối lại</span>
                  ) : !p.is_active ? (
                    <span className="block text-xs text-muted-foreground">Đang tắt</span>
                  ) : null}
                </span>
                {selected && <Check className="size-4 flex-none text-primary" aria-label="Đang chọn" />}
              </DropdownMenuItem>
            )
          })}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link href="/connections?muc=facebook" onClick={onNavigate} />} className="min-h-11 gap-2">
            <PlugZap className="size-4" aria-hidden />
            Quản lý Fanpage
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
