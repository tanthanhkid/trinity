"use client"

import { Suspense, useEffect, useMemo, useRef } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useForm, type Resolver } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { useMutation } from "@tanstack/react-query"
import { toast } from "sonner"
import {
  Loader2, ArrowLeft, Save, Phone, PhoneCall, UserRound, CircleCheck, Circle, Megaphone, CalendarHeart, Briefcase, BellRing, Sparkles,
} from "lucide-react"
import {
  Accordion, AccordionContent, AccordionItem, AccordionTrigger,
} from "@/components/ui/accordion"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { FieldError } from "@/components/ui/field"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import apiClient from "@/lib/api-client"
import { useSettingsOptions } from "@/hooks/use-settings-options"
import { SourcePicker } from "@/components/source-picker"
import { useAuth } from "@/hooks/use-auth"
import { Forbidden, usePermissions } from "@/lib/rbac"
import { MobileActionBar } from "@/components/app-shell/mobile-action-bar"
import { DealAssigneePicker } from "./_components/deal-assignee-picker"
import { VnDateInput } from "@/components/ui/vn-date-input"
import { VnDateTimeInput } from "@/components/ui/vn-datetime-input"
import { errorMessage } from "@/lib/error-messages"
import { CONTACT_GENDERS } from "@/lib/contact-gender"
import { ModuleIcon } from "@/components/ui/module-icon"
import { cn } from "@/lib/utils"

/**
 * Form tạo contact mới.
 *  - BẮT BUỘC: phone, source_id.
 *  - TUỲ CHỌN: họ tên, ngày sinh, giới tính, địa chỉ, công ty...
 *  - Lock sau khi tạo: phone, full_name, source_id.
 */

const baseSchema = z.object({
  phone: z
    .string()
    .min(1, "Vui lòng nhập số điện thoại")
    .regex(/^(0|\+84)\d{9}$/, "SĐT phải bắt đầu bằng 0 hoặc +84 và có 10 chữ số"),
  phone_2: z
    .string()
    .regex(/^(0|\+84)\d{9}$/, "SĐT 2 không hợp lệ. VD: 0900000003")
    .optional()
    .or(z.literal("")),
  full_name: z.string().optional(),
  // Chưa chọn nguồn = undefined: zod 4 mặc định báo "Invalid input: expected number, received undefined" (tiếng Anh, lộ kỹ thuật).
  source_id: z
    .number({ error: "Vui lòng chọn nguồn" })
    .int()
    .positive("Vui lòng chọn nguồn"),
  stage_id: z.number().int().positive().optional(),
  contact_status_id: z.number().int().positive().optional(),
  birthday: z.string().optional(),
  gender: z.string().optional(),
  current_address: z.string().optional(),
  company_name: z.string().optional(),
  job_title: z.string().optional(),
  email: z
    .string()
    .email("Email không hợp lệ")
    .optional()
    .or(z.literal("")),
  reminder_at: z.string().optional(),
  reminder_notes: z.string().optional(),
  deal_assigned_to: z.number().int().positive().optional(),
})

const schema = baseSchema

type FormData = z.infer<typeof schema>

interface CreateContactResponse {
  contact: { id: string }
  warning: string | null
}

const GENDERS = CONTACT_GENDERS

const PHONE_RE = /^(0|\+84)\d{9}$/

/** Khối của form: số bước + tiêu đề + một câu nói khối này để làm gì. */
function FormSection({ step, title, desc, children }: { step: number; title: string; desc: string; children: React.ReactNode }) {
  return (
    <section className="ax-card ncf-section p-5 max-sm:p-4">
      <header className="mb-5 flex items-start gap-3">
        <span className="ncf-step" aria-hidden>{step}</span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ax-ink">{title}</h2>
          <p className="mt-0.5 text-sm text-ax-ink-3">{desc}</p>
        </div>
      </header>
      {children}
    </section>
  )
}

/** Một trường: nhãn (bắt buộc / tuỳ chọn) · ô nhập · gợi ý hoặc lỗi ngay dưới ô. */
function Field({
  htmlFor, label, required, optional, hint, error, className, children,
}: {
  htmlFor?: string; label: string; required?: boolean; optional?: boolean; hint?: string; error?: string
  className?: string; children: React.ReactNode
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-sm font-medium text-ax-ink">
        {label}
        {required && <span className="text-destructive" aria-hidden>*</span>}
        {optional && <span className="ml-1 rounded-full bg-ax-sunken px-2 py-px text-xs font-normal text-ax-ink-3">tuỳ chọn</span>}
      </Label>
      {children}
      {error ? <FieldError>{error}</FieldError> : hint ? <p className="text-xs text-ax-ink-3">{hint}</p> : null}
    </div>
  )
}

/** Ô nhập có icon bên trái và dấu ✓ bên phải khi giá trị đã hợp lệ. */
function IconInput({ icon: Icon, ok, children }: { icon: React.ElementType; ok?: boolean; children: React.ReactNode }) {
  return (
    <div className="ncf-input relative">
      <Icon className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ax-ink-3" aria-hidden />
      {children}
      {ok && <CircleCheck className="ncf-ok pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-ax-success" aria-hidden />}
    </div>
  )
}

/** Tên viết tắt cho ảnh đại diện xem trước. */
function initialsOf(name?: string) {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return ""
  const a = parts.length > 1 ? parts[parts.length - 2][0] : ""
  return (a + parts[parts.length - 1][0]).toUpperCase()
}

const INPUT = "h-11 rounded-xl pl-10 pr-10 text-[15px]"

function NewContactForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  // Dữ liệu điền sẵn từ query string (SĐT, tên).
  const prefilledPhone = searchParams.get("phone") ?? ""
  const prefilledName = searchParams.get("full_name") ?? ""
  // Nguồn bị khoá khi truyền ?source=<value>. Khớp theo
  // setting_options.value (bền vững nếu admin đổi nhãn).
  const lockedSourceValue = searchParams.get("source") ?? ""
  const { isLoading: authLoading } = useAuth()
  const { can } = usePermissions()
  // Quyền tạo = `contacts.create` (BE `POST /contacts`); thiếu → `<Forbidden />`
  // ở dưới thay vì cho điền form rồi 403.
  const allowed = can("contacts.create")

  const { data: sources = [] } = useSettingsOptions("contact_source")
  const { data: stages = [] } = useSettingsOptions("contact_stage")
  const { data: statuses = [] } = useSettingsOptions("contact_detail_status")
  // Gán thương vụ cho sale = `deals.manage` (BE kiểm phạm vi từng người được gán).
  const canAssignDeal = can("deals.manage")

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(schema) as Resolver<FormData>,
    defaultValues: {
      phone: prefilledPhone,
      full_name: prefilledName,
    },
  })

  const sourceId = watch("source_id")
  const stageId = watch("stage_id")
  const contactStatusId = watch("contact_status_id")
  const gender = watch("gender")
  const dealAssignedTo = watch("deal_assigned_to")
  const birthday = watch("birthday")
  const phone = watch("phone")
  const phone2 = watch("phone_2")
  const fullName = watch("full_name")
  const email = watch("email")
  const address = watch("current_address")
  const company = watch("company_name")
  const jobTitle = watch("job_title")
  const reminderAt = watch("reminder_at")
  const reminderNotes = watch("reminder_notes")

  // Nguồn khoá: tìm option theo value (vd "facebook"). null khi không truyền
  // param hoặc option chưa tồn tại trên môi trường → fallback dropdown tự chọn.
  const lockedSource = useMemo(
    () => (lockedSourceValue ? sources.find((o) => o.value === lockedSourceValue) ?? null : null),
    [lockedSourceValue, sources],
  )
  // Gán source_id 1 lần khi options đã tải (ref-guard chống render-storm — sources
  // load async nên không đặt được vào defaultValues).
  const lockedSourceAppliedRef = useRef(false)
  useEffect(() => {
    if (!lockedSource || lockedSourceAppliedRef.current) return
    lockedSourceAppliedRef.current = true
    setValue("source_id", lockedSource.id, { shouldValidate: true })
  }, [lockedSource, setValue])

  const mutation = useMutation<CreateContactResponse, Error, FormData>({
    mutationFn: async (data) => {
      const payload = {
        ...data,
        email: data.email || undefined,
        phone_2: data.phone_2 || undefined,
        reminder_at: data.reminder_at ? new Date(data.reminder_at).toISOString() : undefined,
      }
      if (!canAssignDeal) delete payload.deal_assigned_to
      const res = await apiClient.post<CreateContactResponse>(
        "/contacts",
        payload,
      )
      return res.data
    },
    onSuccess: (response) => {
      if (response.warning) {
        toast.warning(response.warning)
      } else {
        toast.success("Đã tạo khách hàng thành công")
      }
      router.push(`/contacts/${response.contact.id}`)
    },
    onError: (err) => {
      toast.error(errorMessage(err, "Chưa tạo được khách hàng"))
    },
  })

  if (authLoading) {
    return <div className="py-24 text-center text-muted-foreground">Đang tải...</div>
  }
  if (!allowed) return <Forbidden message="Cần quyền Thêm khách hàng." />

  // Chỉ để HIỂN THỊ (xem trước + đếm ô đã điền); kiểm hợp lệ thật vẫn là zod ở trên.
  const phoneOk = PHONE_RE.test((phone ?? "").trim())
  const phone2Ok = !!phone2 && PHONE_RE.test(phone2.trim())
  const sourceLabel = lockedSource?.label ?? sources.find((o) => o.id === sourceId)?.label
  const stageLabel = stages.find((o) => o.id === stageId)?.label
  const statusLabel = statuses.find((o) => o.id === contactStatusId)?.label
  const ready = phoneOk && !!sourceLabel
  const filled = (...v: unknown[]) => v.filter((x) => typeof x === "string" ? x.trim() !== "" : x != null).length
  const personalCount = filled(birthday, gender, address, email)
  const workCount = filled(company, jobTitle)
  const reminderCount = filled(reminderAt, reminderNotes)
  const initials = initialsOf(fullName)

  const MORE = [
    { value: "personal", icon: CalendarHeart, title: "Thông tin cá nhân", sub: "Ngày sinh, giới tính, địa chỉ, email", count: personalCount },
    { value: "work", icon: Briefcase, title: "Thông tin công việc", sub: "Công ty, chức danh", count: workCount },
    { value: "reminder", icon: BellRing, title: "Nhắc việc", sub: "Hẹn ngày giờ nhắc chăm sóc khách", count: reminderCount },
  ] as const

  const moreTrigger = (m: (typeof MORE)[number]) => (
    <AccordionTrigger className="ncf-more-trigger rounded-xl px-4 py-3.5 hover:no-underline max-sm:min-h-11">
      <span className="flex min-w-0 flex-1 items-center gap-3">
        <span className="ncf-more-ico" aria-hidden><m.icon className="size-[18px]" /></span>
        <span className="min-w-0 text-left">
          <span className="block font-semibold text-ax-ink">{m.title}</span>
          <span className="block truncate text-xs font-normal text-ax-ink-3">{m.sub}</span>
        </span>
        {m.count > 0 && <span className="ml-auto mr-2 shrink-0 rounded-full bg-ax-primary-soft px-2.5 py-0.5 text-xs font-semibold text-ax-primary-ink">Đã điền {m.count}</span>}
      </span>
    </AccordionTrigger>
  )

  return (
    <div className="ncf mx-auto max-w-5xl space-y-5">
      <Link
        href="/contacts"
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground w-fit max-sm:min-h-11"
      >
        <ArrowLeft className="h-4 w-4" /> Quay lại khách hàng
      </Link>
      <header className="flex items-start gap-4">
        <ModuleIcon module="contacts" size="xl" className="max-sm:hidden" />
        <div className="min-w-0">
          <h1 className="text-3xl font-bold tracking-[-0.02em] text-ax-ink max-sm:text-2xl">Thêm khách hàng mới</h1>
          <p className="mt-1 text-sm text-ax-ink-2">
            Chỉ cần <b className="font-semibold text-ax-ink">số điện thoại</b> và <b className="font-semibold text-ax-ink">nguồn khách</b> là lưu được — phần còn lại điền sau cũng được.
          </p>
        </div>
      </header>
      {/* 2 cột (form chính + cột xem trước) — cột xem trước xếp XUỐNG DƯỚI form trên màn hẹp. */}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)] lg:items-start">
      <form
        onSubmit={handleSubmit((data) => mutation.mutate(data))}
        className="space-y-4"
      >
        <FormSection step={1} title="Liên hệ" desc="Số điện thoại dùng để nhận ra khách ở mọi kênh, không sửa được sau khi tạo.">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field htmlFor="phone" label="Số điện thoại" required error={errors.phone?.message} hint="Bắt đầu bằng 0 hoặc +84, đủ 10 số">
              <IconInput icon={Phone} ok={phoneOk}>
                <Input
                  id="phone"
                  placeholder="0900000001"
                  inputMode="tel"
                  autoComplete="tel"
                  pattern="[0-9+]*"
                  className={INPUT}
                  aria-invalid={!!errors.phone}
                  {...register("phone")}
                />
              </IconInput>
            </Field>
            <Field htmlFor="phone_2" label="Số dự phòng" optional error={errors.phone_2?.message}>
              <IconInput icon={PhoneCall} ok={phone2Ok}>
                <Input
                  id="phone_2"
                  placeholder="0900000003"
                  inputMode="tel"
                  pattern="[0-9+]*"
                  className={INPUT}
                  aria-invalid={!!errors.phone_2}
                  {...register("phone_2")}
                />
              </IconInput>
            </Field>
            <Field htmlFor="full_name" label="Họ và tên" optional className="sm:col-span-2">
              <IconInput icon={UserRound}>
                <Input
                  id="full_name"
                  placeholder="Nhập họ và tên"
                  autoComplete="name"
                  className={INPUT}
                  {...register("full_name")}
                />
              </IconInput>
            </Field>
          </div>
        </FormSection>

        <FormSection step={2} title="Nguồn & người phụ trách" desc="Khách đến từ đâu, ai chăm sóc và đang ở bước nào.">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              htmlFor="source_id"
              label="Nguồn khách"
              required
              className="sm:col-span-2"
              error={errors.source_id?.message}
              hint={lockedSource ? "Nguồn được gán sẵn." : "Chọn nguồn có sẵn hoặc gõ tên nguồn mới (Quản trị thêm được nguồn mới)."}
            >
              {lockedSource ? (
                <IconInput icon={Megaphone} ok>
                  <Input value={lockedSource.label} disabled readOnly className={cn(INPUT, "bg-muted")} />
                </IconInput>
              ) : (
                <SourcePicker
                  id="source_id"
                  value={sourceId ? String(sourceId) : ""}
                  onChange={(v) => setValue("source_id", v ? Number(v) : 0, { shouldValidate: true })}
                  options={sources}
                />
              )}
            </Field>
            {canAssignDeal && (
              <Field
                label="Gán thương vụ cho người phụ trách"
                optional
                className="sm:col-span-2"
                error={errors.deal_assigned_to?.message}
                hint="Chọn người phụ trách để tự tạo thương vụ và chia sẻ khách hàng với người được gán."
              >
                <DealAssigneePicker
                  value={dealAssignedTo}
                  invalid={!!errors.deal_assigned_to}
                  onChange={(next) => {
                    setValue("deal_assigned_to", next, { shouldValidate: true })
                  }}
                />
              </Field>
            )}
            <Field label="Giai đoạn" optional>
              <Select
                value={stageId ? String(stageId) : ""}
                onValueChange={(v) =>
                  setValue(
                    "stage_id",
                    v ? Number(v) : undefined,
                  )
                }
                items={stages.map((o) => ({ value: String(o.id), label: o.label }))}
              >
                <SelectTrigger className="h-11 w-full rounded-xl">
                  <SelectValue placeholder="Mặc định: Mới">
                    {(v) => {
                      if (typeof v !== "string" || !v) return null
                      return stages.find((o) => String(o.id) === v)?.label ?? null
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {stages.map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Trạng thái chi tiết" optional>
              <Select
                value={contactStatusId ? String(contactStatusId) : ""}
                onValueChange={(v) =>
                  setValue(
                    "contact_status_id",
                    v ? Number(v) : undefined,
                  )
                }
                items={statuses.map((o) => ({ value: String(o.id), label: o.label }))}
              >
                <SelectTrigger className="h-11 w-full rounded-xl">
                  <SelectValue placeholder="Chưa chọn">
                    {(v) => {
                      if (typeof v !== "string" || !v) return null
                      return statuses.find((o) => String(o.id) === v)?.label ?? null
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {statuses.map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </FormSection>

        <section className="ax-card ncf-section p-2">
          <p className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wide text-ax-ink-3 uppercase">Thêm chi tiết · tuỳ chọn</p>
        <Accordion multiple className="w-full">
          <AccordionItem value="personal" className="border-none">
            {moreTrigger(MORE[0])}
            <AccordionContent className="px-4 pt-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="birthday">Ngày sinh</Label>
                  <VnDateInput
                    id="birthday"
                    value={birthday ?? ""}
                    onChange={(iso) => setValue("birthday", iso || undefined)}
                    placeholder="DD/MM/YYYY"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Giới tính</Label>
                  <Select
                    value={gender ?? ""}
                    onValueChange={(v) => setValue("gender", v ?? undefined)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Chọn giới tính">
                        {(v) => {
                          if (typeof v !== "string" || !v) return null
                          return GENDERS.find((g) => g.value === v)?.label ?? null
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {GENDERS.map((g) => (
                        <SelectItem key={g.value} value={g.value}>
                          {g.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="current_address">Địa chỉ hiện tại</Label>
                  <Input
                    id="current_address"
                    placeholder="123 Example Street, District 1"
                    {...register("current_address")}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="ten@example.com"
                    {...register("email")}
                  />
                  {errors.email && (
                    <FieldError>{errors.email.message}</FieldError>
                  )}
                </div>
              </div>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="work" className="border-none">
            {moreTrigger(MORE[1])}
            <AccordionContent className="px-4 pt-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="company_name">Công ty</Label>
                  <Input
                    id="company_name"
                    placeholder="Công ty ABC"
                    {...register("company_name")}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="job_title">Chức danh</Label>
                  <Input
                    id="job_title"
                    placeholder="Nhân viên văn phòng"
                    {...register("job_title")}
                  />
                </div>
              </div>
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="reminder" className="border-none">
            {moreTrigger(MORE[2])}
            <AccordionContent className="px-4 pt-2 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="reminder_at">Lịch hẹn nhắc</Label>
                  <VnDateTimeInput
                    id="reminder_at"
                    value={reminderAt}
                    onChange={(v) => setValue("reminder_at", v, { shouldDirty: true })}
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="reminder_notes">Ghi chú nhắc</Label>
                <Textarea
                  id="reminder_notes"
                  placeholder="Gửi báo giá sáng mai..."
                  rows={3}
                  {...register("reminder_notes")}
                />
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        </section>

        <MobileActionBar className="ncf-bar sm:items-center sm:gap-3">
          <p className="mr-auto flex items-center gap-2 text-sm max-sm:hidden" aria-live="polite">
            {ready ? (
              <><CircleCheck className="size-4 text-ax-success" aria-hidden /><span className="font-medium text-ax-ink">Đủ thông tin để lưu</span></>
            ) : (
              <><Sparkles className="size-4 text-ax-ink-3" aria-hidden /><span className="text-ax-ink-3">Còn thiếu: {[!phoneOk && "số điện thoại", !sourceLabel && "nguồn khách"].filter(Boolean).join(", ")}</span></>
            )}
          </p>
          <Button
            type="button"
            variant="ghost"
            className="h-11"
            onClick={() => router.back()}
            disabled={mutation.isPending}
          >
            Huỷ
          </Button>
          <Button
            type="submit"
            className="h-11 px-6"
            disabled={mutation.isPending}
          >
            {mutation.isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-2 h-4 w-4" />
            )}
            Lưu khách hàng
          </Button>
        </MobileActionBar>
      </form>

      {/* Cột phải — XEM TRƯỚC thẻ khách đang tạo (chỉ đọc giá trị form) + hai điều kiện để lưu + lưu ý.
          Không có logic/state riêng nên không rủi ro với luồng submit của form bên trái. */}
      <aside className="space-y-4 lg:sticky lg:top-4">
        <div className="ncf-preview" aria-label="Xem trước khách hàng">
          <p className="text-xs font-semibold tracking-wide text-white/70 uppercase">Xem trước</p>
          <div className="mt-3 flex items-center gap-3">
            <span className="ncf-avatar" aria-hidden>{initials || <UserRound className="size-6" />}</span>
            <div className="min-w-0">
              <p className="truncate text-lg font-semibold text-white">{fullName?.trim() || "Khách chưa có tên"}</p>
              <p className="truncate text-sm text-white/75 tabular-nums">{phone?.trim() || "Chưa có số điện thoại"}</p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-1.5">
            <span className="ncf-chip">{sourceLabel ?? "Chưa chọn nguồn"}</span>
            <span className="ncf-chip">{stageLabel ?? "Mới"}</span>
            {statusLabel && <span className="ncf-chip">{statusLabel}</span>}
          </div>
        </div>

        <div className="ax-card p-4">
          <p className="text-sm font-semibold text-ax-ink">Để lưu được</p>
          <ul className="mt-2 space-y-2 text-sm">
            {[
              { ok: phoneOk, label: "Số điện thoại hợp lệ" },
              { ok: !!sourceLabel, label: "Đã chọn nguồn khách" },
            ].map((c) => (
              <li key={c.label} className={cn("flex items-center gap-2", c.ok ? "text-ax-ink" : "text-ax-ink-3")}>
                {c.ok ? <CircleCheck className="ncf-ok size-4 text-ax-success" aria-hidden /> : <Circle className="size-4" aria-hidden />}
                {c.label}
              </li>
            ))}
          </ul>
          <div className="mt-4 border-t border-ax-line pt-3 text-xs text-ax-ink-3">
            <p className="font-semibold text-ax-ink-2">Trước khi lưu</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4">
              <li>Số điện thoại là bắt buộc và không sửa được sau khi tạo.</li>
              <li>Điền càng đủ thông tin, việc chăm sóc khách càng chính xác.</li>
              <li>Khách hàng trùng SĐT với người khác sẽ bị từ chối lưu.</li>
            </ul>
          </div>
        </div>
      </aside>
      </div>
    </div>
  )
}

// useSearchParams() bắt buộc bọc trong <Suspense> (Next.js 16 — tránh prerender error).
export default function NewContactPage() {
  return (
    <Suspense
      fallback={
        <div className="py-24 text-center text-muted-foreground">Đang tải...</div>
      }
    >
      <NewContactForm />
    </Suspense>
  )
}
