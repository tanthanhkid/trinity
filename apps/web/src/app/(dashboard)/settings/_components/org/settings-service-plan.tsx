"use client"

import { daysUntil, EXPIRY_WARNING_DAYS, usagePercent, usageText, type ServicePlan } from "@/lib/service-plan"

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

/** Cài đặt › Tổ chức: MỘT thẻ gói của công ty: tên gói, chủ gói, hạn, khách và người dùng x/y, tính năng chưa có. */
export function SettingsServicePlan({ plan, now }: { plan: ServicePlan; now?: Date }) {
  if (plan.limits_enabled === false) return null
  const { limits, usage } = plan
  const cap = limits.contacts_per_company
  // Máy chủ đếm dừng ở trần + 1: hiển thị không vượt trần.
  const used = usage.contacts === null ? null : cap === null ? usage.contacts : Math.min(usage.contacts, cap)
  const full = cap !== null && used !== null && used >= cap
  const userCap = limits.users_per_company
  const users = usage.users
  const usersOver = userCap !== null && users !== null && users > userCap
  const usersFull = userCap !== null && users !== null && users >= userCap
  const upgradable = plan.plan === "free" || plan.plan === "pro"
  const left = daysUntil(plan.expires_at, now)
  const expiring = !plan.expired && left !== null && left <= EXPIRY_WARNING_DAYS
  const missing = plan.missing_features ?? []
  return (
    <section
      aria-label="Gói dịch vụ"
      data-testid="service-plan"
      className="space-y-4 rounded-[var(--radius)] border bg-card p-5 shadow-[var(--shadow-card)]"
    >
      <div>
        <p className="text-sm text-muted-foreground">Gói dịch vụ</p>
        <p className="text-lg font-semibold">{plan.label}</p>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="plan-source">
          {plan.source === "override"
            ? "Gói riêng theo thoả thuận của công ty."
            : plan.owner_email
              ? `Theo gói của chủ sở hữu (${plan.owner_email}).`
              : "Theo gói của chủ sở hữu."}
        </p>
        {plan.expires_at && !plan.expired && (
          <p className="mt-1 text-sm text-muted-foreground" data-testid="plan-expiry">
            Hạn dùng gói: {new Date(plan.expires_at).toLocaleDateString("vi-VN")}
          </p>
        )}
        {plan.expired && (
          <p className="mt-1 text-sm text-destructive" role="status">
            Gói của chủ sở hữu đã hết hạn nên đang áp dụng hạn mức gói Free. Dữ liệu vẫn giữ nguyên; gia hạn là dùng lại ngay.
          </p>
        )}
        {expiring && (
          <p className="mt-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
            {left !== null && left <= 0 ? "Gói hết hạn trong hôm nay." : `Gói sắp hết hạn, còn ${left} ngày.`} Liên hệ Trinity để gia hạn.
          </p>
        )}
      </div>
      <Meter label="Khách hàng của công ty" used={used} limit={cap} />
      <Meter label="Người dùng của công ty (kể cả lời mời đang chờ)" used={users} limit={userCap} />
      {usersOver && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          Công ty đang vượt hạn mức người dùng: {users}/{userCap}. Không ai bị gỡ, nhưng chưa mời hoặc mở khoá thêm người được.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Số công ty chủ sở hữu được tạo:{" "}
        {limits.companies === null ? "không giới hạn" : `tối đa ${limits.companies.toLocaleString("vi-VN")}`}.
      </p>
      {missing.length > 0 && (
        <p className="text-sm text-muted-foreground" data-testid="plan-missing">
          Chưa có trong gói này: {missing.map((f) => f.label).join(", ")}.
        </p>
      )}
      {full && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          Công ty đã đủ {limits.contacts_per_company?.toLocaleString("vi-VN")} khách hàng của gói {plan.label}. Chưa thêm được khách
          mới; liên hệ Trinity để nâng gói. Khách hàng hiện có vẫn xem và sửa bình thường.
        </p>
      )}
      {upgradable && !full && !usersFull && (
        <p className="text-xs text-muted-foreground">Cần thêm khách hàng, người dùng hoặc công ty? Liên hệ Trinity để nâng gói.</p>
      )}
    </section>
  )
}
