"use client"

import type { LucideIcon } from "lucide-react"
import { ArrowRight, CalendarDays, ChevronDown, Clock, LayoutTemplate, MessageSquareReply, Pencil, Plus, Star, Workflow } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { LOAI_MAU, MAU, mauPhoBien, type LoaiMau, type Mau } from "./mau-data"

export const MAU_ROUTE = "/marketing/tu-dong/mau"
export const LOAI_ICON: Record<LoaiMau, LucideIcon> = { bl: MessageSquareReply, kb: Workflow, ld: CalendarDays }

/** Thẻ mẫu: loại (icon màu) · «Phổ biến» · thời gian cài · tên · luồng «Khách làm gì → Fanpage làm gì» tách 2 dòng · lời mời xem thử. */
export function MauCard({ m }: { m: Mau }) {
  const Icon = LOAI_ICON[m.loai]
  const i = m.cau.indexOf("→")
  const khach = i > 0 ? m.cau.slice(0, i).trim() : ""
  const page = i > 0 ? m.cau.slice(i + 1).trim() : m.cau
  return (
    <Link href={`${MAU_ROUTE}?mau=${m.id}`} data-testid="mau-card" data-loai={m.loai} className="mau-card group">
      <span className="flex items-center gap-1.5">
        <span className="mau-card-loai"><Icon className="size-3.5" aria-hidden />{LOAI_MAU[m.loai].label}</span>
        {m.pho && <span className="mau-card-pho"><Star className="size-3" aria-hidden />Phổ biến</span>}
        <span className="ml-auto inline-flex items-center gap-1 text-xs text-ax-ink-3"><Clock className="size-3.5" aria-hidden />~{m.phut} phút</span>
      </span>
      <b className="text-[16px] leading-snug font-semibold text-ax-ink">{m.ten}</b>
      {khach ? (
        <span className="mau-flow">
          <span className="mau-flow-row"><span className="mau-flow-who">Khách</span><span>{khach}</span></span>
          <span className="mau-flow-row"><span className="mau-flow-who" data-page="">Fanpage</span><span>{page}</span></span>
        </span>
      ) : (
        <span className="flex-1 text-sm text-ax-ink-2">{m.cau}</span>
      )}
      <span className="mau-card-go">Xem thử &amp; dùng<ArrowRight className="size-4" aria-hidden /></span>
    </Link>
  )
}

export function MauGrid({ list }: { list: readonly Mau[] }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 [&>li]:h-full">
      {list.map((m) => <li key={m.id}><MauCard m={m} /></li>)}
    </ul>
  )
}

/** Nút «Thêm luật» / «Kịch bản mới»: menu 2 lựa chọn — Từ thư viện mẫu (khuyên dùng) hoặc Tự tạo từ đầu. */
export function CreateMenu({ loai, label, onScratch, disabled, scratchHint }: { loai: Exclude<LoaiMau, "ld">; label: string; onScratch: () => void; disabled?: boolean; scratchHint: string }) {
  const n = MAU.filter((m) => m.loai === loai).length
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={disabled} render={<Button variant="ax-primary" size="ax" className="max-sm:h-11" />}>
        <Plus className="size-4" aria-hidden />{label}<ChevronDown className="size-4 opacity-70" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 p-1.5">
        <DropdownMenuItem render={<Link href={`${MAU_ROUTE}?loai=${loai}`} />} className="items-start gap-3 p-2.5">
          <LayoutTemplate className="mt-0.5 size-5 text-ax-primary" aria-hidden />
          <span className="min-w-0">
            <b className="block text-sm">Từ thư viện mẫu <span className="ml-1 rounded-full bg-ax-primary-soft px-1.5 py-0.5 text-xs font-medium text-ax-primary-ink">Khuyên dùng</span></b>
            <span className="text-xs text-ax-ink-2">{n} mẫu dựng sẵn, sửa vài chữ là chạy</span>
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onScratch} className="items-start gap-3 p-2.5">
          <Pencil className="mt-0.5 size-5 text-ax-ink-2" aria-hidden />
          <span className="min-w-0">
            <b className="block text-sm">Tự tạo từ đầu</b>
            <span className="text-xs text-ax-ink-2">{scratchHint}</span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Trạng thái trống: lời mời + 3 mẫu phổ biến của loại + «Xem cả thư viện mẫu» / «Tự tạo từ đầu». */
export function MauEmpty({ loai, title, onScratch, disabled }: { loai: Exclude<LoaiMau, "ld">; title: string; onScratch: () => void; disabled?: boolean }) {
  const Icon = LOAI_ICON[loai]
  return (
    <section className="space-y-4 rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-5 shadow-ax-card" data-testid="mau-empty">
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="inline-flex size-10 items-center justify-center rounded-full bg-ax-primary-soft text-ax-primary-ink"><Icon className="size-5" aria-hidden /></span>
        <h3 className="text-[16px] font-semibold text-ax-ink">{title}</h3>
        <p className="max-w-md text-sm text-ax-ink-2">Bắt đầu nhanh bằng một mẫu dựng sẵn — sửa vài chữ là chạy, mẫu mới luôn ở chế độ thử trước.</p>
      </div>
      <MauGrid list={mauPhoBien(loai)} />
      <div className="flex flex-wrap justify-center gap-2">
        <Link href={`${MAU_ROUTE}?loai=${loai}`} className={cn(buttonVariants({ variant: "ax-primary", size: "ax" }), "max-sm:h-11")}>Xem cả thư viện mẫu</Link>
        <Button variant="ghost" size="ax" onClick={onScratch} disabled={disabled} className="max-sm:h-11">Tự tạo từ đầu</Button>
      </div>
    </section>
  )
}

/** Fanpage đang chọn dùng được để tạo luật / kịch bản / dùng mẫu: đang bật và còn nối. */
export function pageUsable(p: { is_active: boolean; disconnected?: boolean } | null | undefined): boolean {
  return !!p && p.is_active && !p.disconnected
}

/** Lời giải thích khi Fanpage đang chọn chưa dùng được (tắt / ngắt / chưa có) + link Kết nối. */
export function PageLockNote({ page, what }: { page: { name: string } | null; what: string }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-ax-warn-soft px-3 py-2 text-sm text-ax-ink" data-testid="page-lock">
      {page ? `Fanpage «${page.name}» đang tắt hoặc đã ngắt kết nối nên chưa ${what} được.` : `Chọn một Fanpage đã nối ở thanh bên để ${what}.`}
      <Link href="/connections?muc=facebook" className="inline-flex min-h-11 items-center font-medium text-ax-primary-ink hover:underline sm:min-h-0">Mở Kết nối Fanpage</Link>
    </p>
  )
}
