"use client"

import { Suspense, useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { cn } from "@/lib/utils"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { QUICK_TAB, QUICK_TABS_LIST } from "@/components/app-shell/tabs"
import { Forbidden, usePermissions } from "@/lib/rbac"
import { isOrgFeatureOn } from "@trinity/rbac"
import { useAuth } from "@/hooks/use-auth"
import { useOrgFeatures } from "@/hooks/use-org-features"
import {
  REPORT_TAB_GROUPS,
  DEFAULT_REPORT_TAB,
  type ReportTabGroup,
} from "./_components/report-tabs-config"
import { reportTabAllowed } from "./_components/report-tab-access"
import { useScreenAgent } from "@/components/fb/screen-agent"
import { reportsAgent } from "./_components/reports-agent"
import { ModuleIcon } from "@/components/ui/module-icon"

function ReportsContent() {
  const { can, grants } = usePermissions()
  const { isLoading: authLoading } = useAuth()
  const { features } = useOrgFeatures()
  const searchParams = useSearchParams()
  const tabFromUrl = searchParams.get("tab")

  // Nhóm + tab hiển thị theo quyền — mỗi tab 1 quyền khai trong config
  const visibleGroups = useMemo<ReportTabGroup[]>(
    () =>
      REPORT_TAB_GROUPS.map((g) => ({
        ...g,
        tabs: g.tabs.filter(
          (t) => reportTabAllowed(t, can) && (!t.feature || isOrgFeatureOn(features, t.feature)),
        ),
      })).filter((g) => g.tabs.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `can` đọc grants từ store
    [grants, features],
  )

  const [tab, setTab] = useState<string>(
    () => tabFromUrl ?? DEFAULT_REPORT_TAB,
  )

  // Quyền hydrate muộn / ?tab= không thuộc quyền → nhảy về tab hợp lệ đầu tiên
  // (bail-out: KHÔNG setState khi tab hiện tại đã hợp lệ). Chưa có tab nào hiện
  // (quyền chưa tải xong): KHÔNG reset — để deep-link ?tab= không bị ghi đè.
  useEffect(() => {
    if (visibleGroups.length === 0) return
    const allVisible = visibleGroups.flatMap((g) => g.tabs)
    if (allVisible.some((t) => t.value === tab)) return
    setTab(
      allVisible.some((t) => t.value === DEFAULT_REPORT_TAB)
        ? DEFAULT_REPORT_TAB
        : allVisible[0].value,
    )
  }, [visibleGroups, tab])

  const visibleKey = visibleGroups.flatMap((g) => g.tabs.map((t) => t.value)).join(",")
  const agentDef = useMemo(() => (visibleKey ? reportsAgent(visibleKey.split(","), setTab) : null), [visibleKey])
  useScreenAgent(agentDef)

  const activeGroup =
    visibleGroups.find((g) => g.tabs.some((t) => t.value === tab)) ??
    visibleGroups[0]

  // Chờ `/auth/me` xong rồi mới kết luận "không có quyền" (tránh nhá Forbidden
  // khi quyền chưa hydrate). Không có tab nào → KHÔNG render tab/gọi API nào.
  if (authLoading && visibleGroups.length === 0) {
    return <div className="p-4 text-sm text-muted-foreground">Đang tải báo cáo…</div>
  }
  if (visibleGroups.length === 0) {
    return <Forbidden message="Cần ít nhất một quyền xem báo cáo." />
  }

  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-3 text-[22px] font-semibold leading-tight tracking-tight text-foreground">
        <ModuleIcon module="reports" size="lg" />
        Báo cáo
      </h1>

      <Tabs value={tab} onValueChange={(v) => setTab(v ?? tab)} className="space-y-4">
        {/* Hàng 1: nhóm chủ đề — «tab trang» (thiết kế 12/2026: gạch chân màu nhấn, cao 44px, cuộn ngang trên điện thoại) */}
        <div role="group" aria-label="Nhóm báo cáo" className="fb-page-tabs max-sm:flex-nowrap">
          {visibleGroups.map((g) => {
            const isActive = g.key === activeGroup?.key
            return (
              <button
                key={g.key}
                type="button"
                aria-pressed={isActive}
                onClick={() => setTab(g.tabs[0].value)}
                className={cn(
                  "fb-page-tab shrink-0 whitespace-nowrap max-sm:min-h-11",
                  "aria-pressed:font-semibold aria-pressed:text-ax-primary-ink",
                  "aria-pressed:after:absolute aria-pressed:after:inset-x-2 aria-pressed:after:-bottom-px aria-pressed:after:h-[3px] aria-pressed:after:rounded-t-[3px] aria-pressed:after:bg-ax-primary aria-pressed:after:content-['']",
                )}
              >
                {g.label}
                {g.tabs.length > 1 && <span className="fb-page-tab-count">{g.tabs.length}</span>}
              </button>
            )
          })}
        </div>

        {/* Hàng 2: tab con của nhóm đang chọn */}
        {activeGroup && activeGroup.tabs.length > 1 && (
          <TabsList variant="line" layout="wrap" className={QUICK_TABS_LIST}>
            {activeGroup.tabs.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className={QUICK_TAB}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        )}

        {visibleGroups.flatMap((g) =>
          g.tabs.map((t) => (
            <TabsContent key={t.value} value={t.value}>
              <t.Component />
            </TabsContent>
          )),
        )}
      </Tabs>
    </div>
  )
}

export default function ReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-4 text-sm text-muted-foreground">Đang tải báo cáo…</div>
      }
    >
      <ReportsContent />
    </Suspense>
  )
}
