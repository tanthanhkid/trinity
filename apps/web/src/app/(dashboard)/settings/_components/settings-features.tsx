"use client"

import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { orgFeatureText } from "@/lib/org-feature-text"
import { AlarmClock, ArrowRight, Loader2, MessageCircle, Newspaper, ShoppingBag, Target, type LucideIcon } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { toast } from "sonner"
import { BASIC_FEATURES, ORG_FEATURE_GROUPS, ORG_FEATURES, ORG_FEATURE_KEYS } from "@trinity/rbac"
import type { OrgFeatureKey } from "@trinity/rbac"
import { Card, CardContent } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import { Switch } from "@/components/ui/switch"
import { useOrgFeatures, useUpdateOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { SettingsChannelLimits } from "./settings-channel-limits"
import { CustomObjectsSection } from "./custom-objects/custom-objects-section"
import { errorMessage } from "@/lib/error-messages"
import { ModuleIcon } from "@/components/ui/module-icon"

/** Ô icon «Ô màu nhạt» cho từng công tắc: phân hệ có trên menu dùng đúng khoá menu (cùng màu + icon menu trái),
 *  công tắc không có mục menu riêng thì khoá riêng + icon riêng. */
const FEATURE_MODULE: Record<OrgFeatureKey, { module: string; icon?: LucideIcon }> = {
  dashboard: { module: "dashboard" },
  contacts: { module: "contacts" },
  kanban: { module: "kanban" },
  reports: { module: "reports" },
  inbox: { module: "inbox" },
  facebook_page: { module: "automation" },
  zalo_oa: { module: "zalo_oa", icon: MessageCircle },
  social_posting: { module: "social" },
  products: { module: "products" },
  pos: { module: "pos" },
  online_store: { module: "online_store", icon: ShoppingBag },
  newsfeed: { module: "newsfeed" },
  integrations: { module: "connections" },
  ai_briefing: { module: "briefings", icon: Newspaper },
  lead_scoring: { module: "lead_scoring", icon: Target },
  stale_reminders: { module: "stale_reminders", icon: AlarmClock },
}

/**
 * Phân hệ ngoài vòng Facebook (menu chính không còn liệt kê): đang bật thì có nút mở thẳng. Exported để test.
 */
export const MODULE_HREF: Partial<Record<OrgFeatureKey, string>> = {
  kanban: "/kanban",
  products: "/products",
  pos: "/pos",
  newsfeed: "/newsfeed",
  online_store: "/connections?muc=ban-online",
}

/**
 * Cài đặt > Phân hệ khác (trước là «Tính năng») — bật/tắt từng module THEO TỔ CHỨC. Tắt =
 * ẩn khỏi menu + chặn vào thẳng URL với MỌI người (kể cả Quản trị, người chỉ
 * còn thấy Cài đặt để bật lại). KHÔNG phải phân quyền: ai được làm gì vẫn do
 * "Vai trò". Nơi DUY NHẤT bật/tắt module: menu và mục Cài đặt con chỉ hiện khi tính năng bật.
 * Chia theo nhóm (`ORG_FEATURE_GROUPS`). Tab này chỉ hiện với quyền `settings.features`.
 */
export function SettingsFeatures() {
  const aiOn = useAiAgentEnabled()
  const { features, isLoading } = useOrgFeatures()
  const update = useUpdateOrgFeatures()
  const { can } = usePermissions()

  const toggle = (key: OrgFeatureKey, next: boolean) => {
    update.mutate(
      { [key]: next },
      {
        onSuccess: () =>
          toast.success(`Đã ${next ? "BẬT" : "TẮT"} “${orgFeatureText(key, aiOn).label}”`),
        onError: (err) => toast.error(errorMessage(err, "Không lưu được, vui lòng thử lại")),
      },
    )
  }

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Đang tải cấu hình...
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <SettingsChannelLimits />
      <p className="text-sm text-muted-foreground">
        Gói dịch vụ, hạn dùng và số người dùng của công ty xem ở mục <strong>Tổ chức</strong>. Tính năng ngoài gói không bật được.
      </p>
      <p className="text-sm text-muted-foreground">
        Bật phân hệ nào thì phân hệ đó mới hiện ở menu (mục «Phân hệ khác»). Tắt thì ẩn với <strong>mọi người</strong> trong công ty,
        dữ liệu vẫn giữ nguyên, bật lại là thấy. Chủ sở hữu và Quản trị viên là người đổi được các công tắc này.
      </p>
      {ORG_FEATURE_GROUPS.map((group) => {
        // Zalo OA đã gỡ khỏi sản phẩm — không còn công tắc.
        const keys = ORG_FEATURE_KEYS.filter((k) => ORG_FEATURES[k].group === group.key && k !== "zalo_oa")
        const on = keys.filter((k) => features[k]).length
        return (
          <section key={group.key} aria-labelledby={`feature-group-${group.key}`} className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 id={`feature-group-${group.key}`} className="text-sm font-semibold">{group.label}</h3>
              <span className="text-xs text-muted-foreground">Đang bật {on}/{keys.length}</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {keys.map((key) => {
                const { label, description } = orgFeatureText(key, aiOn)
                const basic = (BASIC_FEATURES as readonly string[]).includes(key)
                return (
                  <Card key={key} className={cn("rounded-2xl shadow-none transition-colors", features[key] && "border-[var(--ring)]/40 bg-[var(--accent)]/30")}>
                    <CardContent className="p-0">
                      <label htmlFor={`feature-switch-${key}`} className="flex min-h-16 cursor-pointer items-start gap-3 px-4 py-3.5">
                        <ModuleIcon module={FEATURE_MODULE[key].module} icon={FEATURE_MODULE[key].icon} />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">
                            <span id={`feature-${key}`}>{label}</span>
                            {basic && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 align-middle text-[11px] font-normal text-muted-foreground">Cơ bản</span>}
                          </p>
                          <p className="text-sm text-muted-foreground">{description}</p>
                          {features[key] && MODULE_HREF[key] && (
                            <Link href={MODULE_HREF[key]} className="mt-1.5 inline-flex min-h-8 items-center gap-1 text-sm font-medium text-[var(--color-app-primary-ink)] hover:underline" onClick={(e) => e.stopPropagation()}>
                              Mở {label} <ArrowRight className="size-3.5" aria-hidden />
                            </Link>
                          )}
                        </div>
                        <Switch
                          checked={features[key]}
                          disabled={update.isPending}
                          onCheckedChange={(v) => toggle(key, v)}
                          aria-labelledby={`feature-${key}`}
                          id={`feature-switch-${key}`}
                          className="mt-0.5"
                        />
                      </label>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </section>
        )
      })}
      {can("custom_objects.manage") && (
        <div className="border-t pt-6">
          <CustomObjectsSection />
        </div>
      )}
    </div>
  )
}
