"use client"

import { useCallback, useEffect, useState, type FormEvent } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  ORG_OVERRIDE_LABELS,
  platformAdminApi,
  PlatformAdminError,
  type OrgOverrideId,
  type PlatformOrg,
  type PlatformOrgsPage,
} from "@/lib/platform-admin-api"

const PER_PAGE = 25
const OVERRIDE_IDS: OrgOverrideId[] = ["free", "pro", "enterprise", "custom", "mac_dinh"]
const STATUS_LABELS: Record<string, string> = { active: "Hoạt động", locked: "Bị khoá", deleted: "Đã xoá" }

const dateVi = (iso: string) => new Date(iso).toLocaleDateString("vi-VN")
const ofMax = (n: number, max: number | null) => `${n.toLocaleString("vi-VN")} / ${max === null ? "không giới hạn" : max.toLocaleString("vi-VN")}`

/** Giá trị ô chọn: khoá cũ (kết nối, trợ lý...) hiện như "chưa đặt" để admin chọn lại bằng khoá mới. */
function selectValue(o: PlatformOrg): OrgOverrideId | "" {
  const v = o.override
  return v && (OVERRIDE_IDS as string[]).includes(v) ? (v as OrgOverrideId) : ""
}

/** Tab Công ty: gói thực tế (theo chủ hoặc ghi đè), người dùng x/y, khách; đặt/xoá ghi đè gói theo công ty. */
export function PlatformOrgs({ onSessionLost }: { onSessionLost: () => void }) {
  const [q, setQ] = useState("")
  const [applied, setApplied] = useState("")
  const [page, setPage] = useState(1)
  const [data, setData] = useState<PlatformOrgsPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<number | null>(null)

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof PlatformAdminError && e.status === 401) {
        onSessionLost()
        return
      }
      setError(e instanceof PlatformAdminError ? e.message : "Có trục trặc, thử lại sau.")
    },
    [onSessionLost],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setData(await platformAdminApi.orgs({ q: applied, page, perPage: PER_PAGE }))
    } catch (e) {
      fail(e)
    } finally {
      setLoading(false)
    }
  }, [applied, page, fail])

  useEffect(() => {
    void load()
  }, [load])

  async function setOverride(o: PlatformOrg, plan: OrgOverrideId | null) {
    setSaving(o.org_id)
    setError(null)
    try {
      await platformAdminApi.changeOrgPlan(o.org_id, plan)
      await load() // số người dùng/khách tính lại theo gói mới
    } catch (e) {
      fail(e)
    } finally {
      setSaving(null)
    }
  }

  function search(e: FormEvent) {
    e.preventDefault()
    setPage(1)
    setApplied(q.trim())
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.per_page)) : 1

  return (
    <section className="space-y-4" aria-label="Công ty">
      <form onSubmit={search} className="flex flex-wrap gap-2">
        <Input
          aria-label="Tìm theo tên công ty"
          placeholder="Tìm theo tên công ty"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={100}
          className="h-11 max-w-sm flex-1"
        />
        <Button type="submit" className="h-11">
          Tìm
        </Button>
      </form>
      {error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
      <div className="overflow-x-auto rounded-[var(--radius)] border bg-card">
        <table className="w-full min-w-[960px] text-sm">
          <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2">Công ty</th>
              <th className="px-3 py-2">Trạng thái</th>
              <th className="px-3 py-2">Chủ sở hữu</th>
              <th className="px-3 py-2">Gói thực tế</th>
              <th className="px-3 py-2">Ghi đè gói</th>
              <th className="px-3 py-2">Người dùng</th>
              <th className="px-3 py-2">Khách hàng</th>
              <th className="px-3 py-2">Ngày tạo</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((o) => (
              <tr key={o.org_id} className="border-t align-top" data-testid="org-row">
                <td className="px-3 py-2 font-medium">{o.name}</td>
                <td className="px-3 py-2">{STATUS_LABELS[o.status] ?? o.status}</td>
                <td className="px-3 py-2">{o.owner_email ?? "—"}</td>
                <td className="px-3 py-2">
                  <span className="font-medium">{o.plan_label}</span>
                  <div className="text-xs text-muted-foreground">
                    {o.source === "override" ? "ghi đè theo công ty" : "theo gói của chủ"}
                    {o.expired && <span className="text-destructive"> · gói chủ đã hết hạn</span>}
                  </div>
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Ghi đè gói của ${o.name}`}
                      className="h-9 rounded-md border bg-background px-2"
                      value={selectValue(o)}
                      disabled={saving === o.org_id}
                      onChange={(e) => e.target.value && void setOverride(o, e.target.value as OrgOverrideId)}
                    >
                      {selectValue(o) === "" && <option value="">{o.override ? `Khoá cũ: ${o.override}` : "Chưa ghi đè"}</option>}
                      {OVERRIDE_IDS.map((p) => (
                        <option key={p} value={p}>
                          {ORG_OVERRIDE_LABELS[p]}
                        </option>
                      ))}
                    </select>
                    {o.override !== null && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Xoá ghi đè gói của ${o.name}`}
                        disabled={saving === o.org_id}
                        onClick={() => void setOverride(o, null)}
                      >
                        Xoá ghi đè
                      </Button>
                    )}
                  </div>
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{ofMax(o.users, o.max_users)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{o.max_contacts === null ? "không giới hạn" : ofMax(o.contacts ?? 0, o.max_contacts)}</td>
                <td className="px-3 py-2 whitespace-nowrap">{dateVi(o.created_at)}</td>
              </tr>
            ))}
            {data && data.data.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                  Không có công ty nào khớp.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {loading && !data && (
          <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Đang tải...
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-muted-foreground">{data ? `${data.total.toLocaleString("vi-VN")} công ty` : ""}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>
            Trước
          </Button>
          <span>
            Trang {page}/{pages}
          </span>
          <Button variant="outline" size="sm" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)}>
            Sau
          </Button>
        </div>
      </div>
    </section>
  )
}
