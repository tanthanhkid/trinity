"use client"

import { usagePercent, usageText, type ServicePlan } from "@/lib/service-plan"

function Meter({ label, used, limit }: { label: string; used: number | null; limit: number | null }) {
  if (used === null) {
    return (
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground">không giới hạn</span>
      </div>
    )
  }
  const pct = usagePercent(used, limit)
  const hot = limit !== null && pct >= 90
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>{label}</span>
        <span className={hot ? "font-medium text-destructive" : "text-muted-foreground"}>{usageText(used, limit)}</span>
      </div>
      {limit !== null && (
        <div
          className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label={label}
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className={`h-full rounded-full ${hot ? "bg-destructive" : "bg-primary"}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  )
}

/** Cài đặt › Tổ chức: gói dịch vụ của chủ sở hữu, số khách hàng đã dùng so với trần, số công ty tối đa. */
export function SettingsServicePlan({ plan }: { plan: ServicePlan }) {
  if (plan.limits_enabled === false) return null
  const { limits, usage } = plan
  const cap = limits.contacts_per_company
  // Máy chủ đếm dừng ở trần + 1: hiển thị không vượt trần.
  const used = usage.contacts === null ? null : cap === null ? usage.contacts : Math.min(usage.contacts, cap)
  const full = cap !== null && used !== null && used >= cap
  const upgradable = plan.effective_plan !== "enterprise"
  return (
    <section
      aria-label="Gói dịch vụ"
      data-testid="service-plan"
      className="space-y-4 rounded-[var(--radius)] border bg-card p-5 shadow-[var(--shadow-card)]"
    >
      <div>
        <p className="text-sm text-muted-foreground">Gói dịch vụ</p>
        <p className="text-lg font-semibold">{plan.label}</p>
        {!plan.enabled && plan.plan !== "free" && (
          <p className="mt-1 text-sm text-destructive" role="status">
            Gói {plan.plan === "pro" ? "Pro" : "Enterprise"} của chủ sở hữu đang tạm tắt nên áp dụng hạn mức gói Free.
          </p>
        )}
      </div>
      <Meter label="Khách hàng của công ty" used={used} limit={cap} />
      <p className="text-sm text-muted-foreground">
        Số công ty chủ sở hữu được tạo:{" "}
        {limits.companies === null ? "không giới hạn" : `tối đa ${limits.companies.toLocaleString("vi-VN")}`}.
      </p>
      {full && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          Công ty đã đủ {limits.contacts_per_company?.toLocaleString("vi-VN")} khách hàng của gói {plan.label}. Chưa thêm được khách
          mới; liên hệ Trinity để nâng gói. Khách hàng hiện có vẫn xem và sửa bình thường.
        </p>
      )}
      {upgradable && !full && (
        <p className="text-xs text-muted-foreground">Cần thêm khách hàng hoặc công ty? Liên hệ Trinity để nâng gói.</p>
      )}
    </section>
  )
}
