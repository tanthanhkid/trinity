"use client"

import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { Suspense, useEffect, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import dynamic from "next/dynamic"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import {
  User,
  Users,
  Bell,
  ChevronRight,
  ArrowLeft,
  Tag,
  KeyRound,
  ChevronDown,
  Building2,
  ToggleRight,
  Sparkles,
  Newspaper,
} from "lucide-react"
import type { OrgFeatureKey, OrgFeatures } from "@trinity/rbac"
import { AdminRequired, useOrgRole } from "@/lib/rbac"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { useSetupStatus } from "@/hooks/use-setup-status"
import { SETUP_SETTINGS_TABS } from "@/lib/setup-routes"
import { cn } from "@/lib/utils"
import { SettingsSectionHeader } from "./_components/settings-section-header"
import { ModuleIcon } from "@/components/ui/module-icon"

/** Cuộn lên đầu: vùng cuộn thật là `<main>` (overflow-auto) hoặc window tuỳ layout. */
function scrollToTop() {
  if (typeof window === "undefined") return
  window.scrollTo(0, 0)
  document.querySelector("main")?.scrollTo(0, 0)
}

const TabSkeleton = () => <Skeleton className="h-64 w-full rounded-2xl mt-4" />

const SettingsProfile = dynamic(
  () => import("./_components/settings-profile").then((m) => ({ default: m.SettingsProfile })),
  { loading: TabSkeleton },
)
const SettingsOrg = dynamic(
  () => import("./_components/org/settings-org").then((m) => ({ default: m.SettingsOrg })),
  { loading: TabSkeleton },
)
const SettingsMembers = dynamic(
  () => import("./_components/org/settings-members").then((m) => ({ default: m.SettingsMembers })),
  { loading: TabSkeleton },
)
const SettingsNotifications = dynamic(
  () => import("./_components/settings-notifications").then((m) => ({ default: m.SettingsNotifications })),
  { loading: TabSkeleton },
)
const SettingsCustomerLists = dynamic(
  () => import("./_components/settings-customer-lists").then((m) => ({ default: m.SettingsCustomerLists })),
  { loading: TabSkeleton },
)
const SettingsApiKeys = dynamic(
  () =>
    import("./_components/settings-api-keys").then((m) => ({
      default: m.SettingsApiKeys,
    })),
  { loading: TabSkeleton },
)


const SettingsFeatures = dynamic(
  () => import("./_components/settings-features").then((m) => ({ default: m.SettingsFeatures })),
  { loading: TabSkeleton },
)

const SettingsSalesAssistant = dynamic(
  () => import("./_components/settings-sales-assistant").then((m) => ({ default: m.SettingsSalesAssistant })),
  { loading: TabSkeleton },
)

const SettingsBriefings = dynamic(
  () => import("./_components/settings-briefings").then((m) => ({ default: m.SettingsBriefings })),
  { loading: TabSkeleton },
)


// Exported để test đọc trực tiếp mức truy cập từng tab mà không cần render component client.
// `access: "admin"` = chỉ Quản trị viên / Chủ sở hữu thấy (Thành viên không thấy tab, mở thẳng URL thì gặp
// "Chỉ Quản trị viên chỉnh được mục này"). Không khai `access` = mọi thành viên (Hồ sơ, Thông báo, Tổ chức, Thành viên).
/** Mô tả «Bản tin sáng/chiều» khi máy chủ tắt AI agent (không nhắc trợ lý AI). */
const BRIEFINGS_DESC_NO_AI = "Bản tin số liệu tự động gửi trong app"

export const ALL_TABS = [
  { value: "profile", label: "Hồ sơ cá nhân", icon: User, description: "Thông tin tài khoản, mật khẩu" },
  { value: "org", label: "Tổ chức", icon: Building2, description: "Tên, logo; chuyển chủ sở hữu hoặc xoá tổ chức (Chủ sở hữu)" },
  { value: "members", label: "Thành viên & vai trò", icon: Users, description: "Danh sách thành viên, lời mời, vai trò (Chủ sở hữu, Quản trị viên, Thành viên)" },
  { value: "customer-lists", label: "Danh mục khách hàng", icon: Tag, description: "Nguồn khách, giai đoạn và trạng thái chăm sóc: tự đặt theo cách công ty bạn làm việc", access: "admin" as const, feature: "contacts" as OrgFeatureKey },
  { value: "sales-assistant", label: "Trợ lý bán hàng", icon: Sparkles, description: "Quy tắc chấm điểm khách tiềm năng và ngưỡng nhắc việc treo", access: "admin" as const, feature: "contacts" as OrgFeatureKey },
  { value: "api-keys", label: "Khoá API bên thứ 3", icon: KeyRound, description: "Cấp khoá cho landing page / đối tác tạo khách hàng", access: "admin" as const },
  { value: "features", label: "Phân hệ khác", icon: ToggleRight, description: "Bật/tắt Công việc, Sản phẩm, Bán tại quầy, Bảng tin… Tắt thì ẩn khỏi menu, dữ liệu giữ nguyên", access: "admin" as const },
  { value: "briefings", label: "Bản tin sáng/chiều", icon: Newspaper, description: "Bản tin số liệu tự động gửi trong app; trợ lý AI của bạn có thể viết thay", access: "admin" as const, feature: "ai_briefing" as OrgFeatureKey },
  { value: "notifications", label: "Thông báo", icon: Bell, description: "Cài đặt thông báo" },
] as const

type TabValue = (typeof ALL_TABS)[number]["value"]

/** Khoá màu ô icon của từng mục Cài đặt (`<ModuleIcon>`): mục thuộc hẳn một phân hệ dùng màu phân hệ đó, còn lại màu riêng ổn định theo khoá. */
const TAB_MODULE: Partial<Record<TabValue, string>> = {
  "customer-lists": "contacts",
  "sales-assistant": "contacts",
  briefings: "briefings",
}
const tabModule = (value: TabValue): string => TAB_MODULE[value] ?? `settings.${value}`

// Nhóm các tab theo chủ đề (thiết kế «Tương tác Facebook»: Cửa hàng · Gửi tin · Khác); «Phân hệ khác» = công tắc tính năng.
// Exported để test khoá việc 1 tab bị gỡ khỏi nav mà không cần render component client.
export const TAB_GROUPS = [
  {
    label: "Cửa hàng",
    tabs: ["org", "members"],
  },
  {
    label: "Gửi tin & thông báo",
    tabs: ["notifications", "briefings"],
  },
  {
    label: "Khách hàng",
    tabs: ["customer-lists", "sales-assistant"],
  },
  {
    label: "Khác",
    tabs: ["features", "api-keys"],
  },
  {
    label: "Cá nhân",
    tabs: ["profile"],
  },
] as const

const tabComponents: Record<TabValue, React.ComponentType> = {
  profile: SettingsProfile,
  org: SettingsOrg,
  members: SettingsMembers,
  "customer-lists": SettingsCustomerLists,
  "sales-assistant": SettingsSalesAssistant,
  "api-keys": SettingsApiKeys,
  features: SettingsFeatures,
  briefings: SettingsBriefings,
  notifications: SettingsNotifications,
}

/**
 * Tab có được hiện không: `access: "admin"` cần Quản trị viên/Chủ sở hữu; `feature` (nếu có) = công tắc tổ chức — tắt thì ẩn
 * tab với MỌI người. Exported để test khoá đúng logic đang chạy (không mirror lại trong test).
 */
export function isSettingsTabVisible(
  t: (typeof ALL_TABS)[number],
  isAdmin: boolean,
  features?: OrgFeatures,
): boolean {
  if ("hidden" in t && t.hidden) return false
  if ("feature" in t && features && features[t.feature] === false) return false
  if ("access" in t && t.access === "admin") return isAdmin
  return true
}

/** Mục đã gộp hoặc bỏ → mục thay thế. */
const LEGACY_TAB_ALIASES: Record<string, TabValue> = {
  "contact-sources": "customer-lists",
  "contact-stages": "customer-lists",
  "contact-statuses": "customer-lists",
  // Người dùng, Vai trò, Team đã gộp vào trang Thành viên (3 vai trò cố định; Nhóm là mục thu gọn trong đó).
  users: "members",
  roles: "members",
  teams: "members",
  plan: "features",
}

function isValidTabValue(value: string): value is TabValue {
  return ALL_TABS.some((t) => t.value === value)
}

function SettingsPageContent() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const { isAdmin } = useOrgRole()
  const { features } = useOrgFeatures()

  // Không khai `permission`/`anyOf` → mở cho mọi người đã đăng nhập (vd "Hồ sơ cá nhân", "Thông báo").
  // hệ thống chưa dựng quy trình ⇒ Cài đặt tối giản (tài khoản, người dùng, vai trò, team, kết nối AI, thông báo).
  const { status: setupStatus } = useSetupStatus()
  const aiOn = useAiAgentEnabled()
  // Hệ thống chưa dựng: mọi module đang tắt, nhưng các tab dựng ban đầu (vd Team) vẫn phải dùng được ⇒ bỏ qua công tắc tính năng cho chúng.
  const settingsTabs = ALL_TABS.filter(
    (t) =>
      (setupStatus === "chua_dung"
        ? (SETUP_SETTINGS_TABS as readonly string[]).includes(t.value) && isSettingsTabVisible(t, isAdmin)
        : isSettingsTabVisible(t, isAdmin, features)),
  ).map((t) => (!aiOn && t.value === "briefings" ? { ...t, description: BRIEFINGS_DESC_NO_AI } : t))

  // Mục cũ đã gộp: link cũ (?tab=contact-sources…) vẫn mở đúng chỗ mới.
  const rawTab = searchParams.get("tab")
  const tabParam = rawTab && rawTab in LEGACY_TAB_ALIASES ? LEGACY_TAB_ALIASES[rawTab] : rawTab

  // Kết nối đã thành trang riêng (/connections). Link cũ và chỗ quay về từ OAuth (Facebook/Google/Zalo)
  // vẫn trỏ /settings?tab=integrations… hoặc /settings?zalo_oa=… ⇒ chuyển hướng, giữ nguyên tham số để mục đích hiện đúng.
  const toConnections = rawTab === "integrations" || ["facebook", "zalo_oa", "ket_noi"].some((k) => searchParams.get(k) !== null)
  useEffect(() => {
    if (!toConnections) return
    const q = new URLSearchParams(searchParams.toString())
    q.delete("tab")
    router.replace(`/connections${q.toString() ? `?${q}` : ""}`)
  }, [toConnections, searchParams, router])
  // Chỉ dùng tabParam nếu tồn tại trong settingsTabs (subset RBAC) — không kiểm tra ALL_TABS
  // để tránh non-super_admin deep-link vào tab không có quyền → blank content / API 403.
  const validTabParam =
    tabParam && isValidTabValue(tabParam) && settingsTabs.some((t) => t.value === tabParam)
      ? tabParam
      : null
  // Thành viên mở thẳng URL của mục chỉ Quản trị viên chỉnh được ⇒ báo rõ thay vì rơi về Hồ sơ.
  const adminOnlyBlocked =
    !isAdmin && !!tabParam && isValidTabValue(tabParam) && ALL_TABS.some((t) => t.value === tabParam && "access" in t && t.access === "admin")
  const initialTab = validTabParam ?? "profile"

  const [activeTab, setActiveTab] = useState<TabValue>(initialTab)
  const [mobileTab, setMobileTab] = useState<TabValue | null>(validTabParam)
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => {
    // Mở sẵn nhóm chứa tab đang active
    const group = TAB_GROUPS.find((g) => g.tabs.includes(initialTab as never))
    return new Set(group ? [group.label] : [TAB_GROUPS[0].label])
  })

  // Cho phép nội dung 1 tab  deep-link SANG tab khác bằng <Link href="/settings?tab=...">
  // NGAY TRONG cùng trang — `activeTab` chỉ khởi tạo 1 LẦN từ `initialTab` lúc
  // mount (useState), tab click qua `handleSelectTab` KHÔNG ghi URL nên effect
  // này không tự fire khi user bấm tab thủ công (searchParams không đổi).
  // Điện thoại: `mobileTab` bám URL (`?tab=` = đang ở một mục, không có = danh sách)
  // nên Link nội bộ + nút Back của trình duyệt đều đổi mục đúng; mở/đóng mục cuộn lên đầu.
  useEffect(() => {
    setMobileTab(validTabParam)
    scrollToTop()
    if (validTabParam && validTabParam !== activeTab) {
      setActiveTab(validTabParam)
      const group = TAB_GROUPS.find((g) => g.tabs.includes(validTabParam as never))
      if (group) {
        setExpandedGroups((prev) => (prev.has(group.label) ? prev : new Set(prev).add(group.label)))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validTabParam])

  const activeTabMeta = settingsTabs.find((t) => t.value === activeTab)
  const ActiveComponent = tabComponents[activeTab]

  const activeMobileMeta = mobileTab ? settingsTabs.find((t) => t.value === mobileTab) : null
  const activeMobileLabel = activeMobileMeta?.label ?? null
  const ActiveMobileComponent = mobileTab ? tabComponents[mobileTab] : null

  function toggleGroup(label: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(label)) {
        next.delete(label)
      } else {
        next.add(label)
      }
      return next
    })
  }

  function openMobileTab(value: TabValue | null) {
    router.push(value ? `/settings?tab=${value}` : "/settings")
  }

  function handleSelectTab(value: TabValue) {
    setActiveTab(value)
    // Đảm bảo nhóm chứa tab được mở
    const group = TAB_GROUPS.find((g) => g.tabs.includes(value as never))
    if (group) {
      setExpandedGroups((prev) => {
        if (prev.has(group.label)) return prev
        const next = new Set(prev)
        next.add(group.label)
        return next
      })
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-3 text-[22px] font-semibold leading-tight tracking-tight text-foreground max-sm:sr-only">
        <ModuleIcon module="settings" size="lg" />
        Cài đặt
      </h1>

      {adminOnlyBlocked && <AdminRequired />}

      {/* Desktop: sidebar dọc bên trái + nội dung bên phải */}
      <div className="hidden md:flex gap-6 items-start">
        {/* Sidebar nhóm */}
        <nav aria-label="Mục cài đặt" className="w-60 shrink-0 overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-card p-1.5 shadow-[var(--shadow-card)]">
          {TAB_GROUPS.map((group) => {
            const groupTabs = group.tabs
              .map((v) => settingsTabs.find((t) => t.value === v))
              .filter(Boolean) as (typeof settingsTabs)[number][]

            if (groupTabs.length === 0) return null

            const isOpen = expandedGroups.has(group.label)
            const hasActive = groupTabs.some((t) => t.value === activeTab)

            return (
              <div key={group.label} className="pb-1 last:pb-0">
                {/* Header nhóm */}
                <button
                  onClick={() => toggleGroup(group.label)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--muted)]",
                  )}
                >
                  <span
                    className={cn(
                      "text-sm font-medium",
                      hasActive ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {group.label}
                  </span>
                  <ChevronDown
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform duration-200",
                      isOpen && "rotate-180",
                    )}
                  />
                </button>

                {/* Danh sách tab trong nhóm */}
                {isOpen && (
                  <ul className="space-y-0.5 pb-1">
                    {groupTabs.map((tab) => {
                      const isActive = tab.value === activeTab
                      return (
                        <li key={tab.value}>
                          <button
                            onClick={() => handleSelectTab(tab.value)}
                            className={cn(
                              "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
                              isActive
                                ? "bg-[var(--muted)] font-medium text-foreground"
                                : "text-[var(--color-app-ink-2)] hover:bg-[var(--muted)] hover:text-foreground",
                            )}
                          >
                            <ModuleIcon module={tabModule(tab.value)} icon={tab.icon} size="sm" active={isActive} />
                            <span className="truncate">{tab.label}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )
          })}
        </nav>

        {/* Nội dung tab */}
        <div className="flex-1 min-w-0">
          {activeTabMeta ? (
            <SettingsSectionHeader
              key={activeTabMeta.value}
              icon={activeTabMeta.icon}
              module={tabModule(activeTabMeta.value)}
              title={activeTabMeta.label}
              description={activeTabMeta.description}
            >
              <ActiveComponent />
            </SettingsSectionHeader>
          ) : (
            <ActiveComponent />
          )}
        </div>
      </div>

      {/* Mobile: menu list → detail pattern (giữ nguyên) */}
      <div className="md:hidden">
        {mobileTab === null ? (
          <div className="space-y-3">
            {TAB_GROUPS.map((group) => {
              const groupTabs = group.tabs
                .map((v) => settingsTabs.find((t) => t.value === v))
                .filter(Boolean) as (typeof settingsTabs)[number][]

              if (groupTabs.length === 0) return null

              return (
                <div key={group.label}>
                  <p className="mb-1.5 px-1 text-sm font-medium text-muted-foreground">{group.label}</p>
                  <div className="space-y-1.5">
                    {groupTabs.map((tab) => (
                      <button
                        key={tab.value}
                        onClick={() => openMobileTab(tab.value)}
                        // Giao diện mới: thẻ viền 1px `--border` như mọi khung `.box` của bản demo.
                        className="flex w-full items-center gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-card p-3.5 text-left shadow-[var(--shadow-card)] transition-colors active:bg-muted"
                      >
                        <ModuleIcon module={tabModule(tab.value)} icon={tab.icon} size="lg" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold">{tab.label}</p>
                          <p className="line-clamp-2 text-xs text-muted-foreground">{tab.description}</p>
                        </div>
                        <ChevronRight className="size-5 shrink-0 text-muted-foreground" />
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div>
            <Button
              type="button"
              variant="ghost"
              aria-label="Quay lại danh sách cài đặt"
              onClick={() => openMobileTab(null)}
              className="mb-2 -ml-2 text-[var(--color-app-primary-ink)]"
            >
              <ArrowLeft className="size-4" />
              Quay lại
            </Button>
            {ActiveMobileComponent && (
              <SettingsSectionHeader
                key={mobileTab}
                icon={activeMobileMeta?.icon}
                module={activeMobileMeta ? tabModule(activeMobileMeta.value) : undefined}
                title={activeMobileLabel ?? ""}
                description={activeMobileMeta?.description}
              >
                <ActiveMobileComponent />
              </SettingsSectionHeader>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-2xl" />}>
      <SettingsPageContent />
    </Suspense>
  )
}
