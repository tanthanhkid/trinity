"use client"

import { useMemo, useState } from "react"
import { Check, ChevronsUpDown, Loader2, Plus } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useCreateSettingOption, slugifyValue, type SettingOption } from "@/hooks/use-settings-options"
import { usePermissions } from "@/lib/rbac"
import { errorMessage } from "@/lib/error-messages"
import { cn } from "@/lib/utils"

export interface SourceOption {
  id: number
  label: string
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().trim()
}

/**
 * Chọn nguồn khách: chọn nguồn có sẵn hoặc gõ tên nguồn mới. Tạo nguồn là cài đặt của tổ chức nên chỉ người có quyền
 * `contacts.catalog` (Quản trị) thấy dòng «Tạo nguồn …»; người khác chỉ chọn trong danh sách có sẵn.
 * `value` là id nguồn dạng chuỗi (rỗng = chưa chọn); `extra` là các lựa chọn đặt trước danh sách (vd «Theo Fanpage»).
 */
export function SourcePicker({
  value,
  onChange,
  options,
  extra,
  placeholder = "Chọn hoặc gõ tên nguồn",
  id,
  disabled,
  className,
  allowCreate = true,
}: {
  value: string
  onChange: (v: string) => void
  options: readonly SourceOption[]
  extra?: readonly { value: string; label: string }[]
  placeholder?: string
  id?: string
  disabled?: boolean
  className?: string
  allowCreate?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const { can } = usePermissions()
  const create = useCreateSettingOption("contact_source")
  const canCreate = allowCreate && can("contacts.catalog")

  const all = useMemo(
    () => [...(extra ?? []), ...options.map((o) => ({ value: String(o.id), label: o.label }))],
    [extra, options],
  )
  const selected = all.find((o) => o.value === value)
  const typed = query.trim()
  const exists = typed ? all.some((o) => fold(o.label) === fold(typed)) : true

  async function createNew() {
    const label = typed.slice(0, 100)
    const base = slugifyValue(label) || "nguon"
    let made: SettingOption | null = null
    for (let i = 0; i < 4 && !made; i++) {
      try {
        made = await create.mutateAsync({ group_key: "contact_source", value: i ? `${base}_${i + 1}` : base, label })
      } catch (err) {
        const status = (err as { response?: { status?: number } }).response?.status
        if (status !== 409 || i === 3) {
          toast.error(errorMessage(err, "Không tạo được nguồn"))
          return
        }
      }
    }
    if (made) {
      toast.success(`Đã thêm nguồn "${made.label}"`)
      onChange(String(made.id))
      setQuery("")
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery("") }}>
      <PopoverTrigger
        render={<Button type="button" variant="outline" size="lg" id={id} disabled={disabled} className={cn("w-full justify-between font-normal", className)} />}
      >
        <span className={cn("truncate", !selected && "text-muted-foreground")}>{selected?.label ?? placeholder}</span>
        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[280px] p-0">
        <Command
          filter={(itemValue, search) => (!search.trim() || fold(itemValue).includes(fold(search)) ? 1 : 0)}
        >
          <CommandInput
            placeholder={canCreate ? "Tìm hoặc gõ tên nguồn mới…" : "Tìm nguồn…"}
            value={query}
            onValueChange={setQuery}
            maxLength={100}
          />
          <CommandList>
            {!canCreate && <CommandEmpty>Không có nguồn này. Nhờ quản trị viên thêm nguồn mới.</CommandEmpty>}
            <CommandGroup>
              {all.map((o) => (
                <CommandItem
                  key={o.value}
                  value={o.label}
                  data-checked={o.value === value}
                  onSelect={() => { onChange(o.value); setOpen(false) }}
                >
                  <span className="flex-1 truncate">{o.label}</span>
                  {o.value === value && <Check className="size-4" aria-hidden />}
                </CommandItem>
              ))}
            </CommandGroup>
            {canCreate && typed && !exists && (
              <CommandGroup forceMount>
                <CommandItem forceMount value={`__tao__ ${typed}`} onSelect={() => void createNew()} disabled={create.isPending}>
                  {create.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
                  <span className="truncate">Tạo nguồn &quot;{typed}&quot;</span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
