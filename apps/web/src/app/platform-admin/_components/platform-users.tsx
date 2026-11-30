"use client"

import { useCallback, useEffect, useState, type FormEvent } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  PLAN_IDS,
  PLAN_LABELS,
  platformAdminApi,
  PlatformAdminError,
  type PlanId,
  type PlatformUser,
  type PlatformUsersPage,
} from "@/lib/platform-admin-api"

const PER_PAGE = 25

const dateVi = (iso: string) => new Date(iso).toLocaleDateString("vi-VN")

export function PlatformUsers({ onSessionLost }: { onSessionLost: () => void }) {
  const [q, setQ] = useState("")
  const [applied, setApplied] = useState("")
  const [page, setPage] = useState(1)
  const [data, setData] = useState<PlatformUsersPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)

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
      setData(await platformAdminApi.users({ q: applied, page, perPage: PER_PAGE }))
    } catch (e) {
      fail(e)
    } finally {
      setLoading(false)
    }
  }, [applied, page, fail])

  useEffect(() => {
    void load()
  }, [load])

  async function change(u: PlatformUser, change: { plan?: PlanId; enabled?: boolean; expires_at?: string | null }) {
    setSaving(u.email)
    setError(null)
    try {
      const r = await platformAdminApi.changePlan(u.email, change)
      setData((d) =>
        d
          ? { ...d, data: d.data.map((x) => (x.email === u.email
                  ? {
                      ...x,
                      plan: r.plan,
                      enabled: r.enabled,
                      effective_plan: r.effective_plan,
                      plan_expires_at: r.plan_expires_at ?? null,
                      expired: r.expired ?? false,
                    }
                  : x)) }
          : d,
      )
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
    <section className="space-y-4" aria-label="Người dùng">
      <form onSubmit={search} className="flex flex-wrap gap-2">
        <Input
          aria-label="Tìm theo email"
          placeholder="Tìm theo email"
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
        <table className="w-full min-w-[900px] text-sm">
          <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2">Email</th>
              <th className="px-3 py-2">Gói</th>
              <th className="px-3 py-2">Bật</th>
              <th className="px-3 py-2">Hạn gói</th>
              <th className="px-3 py-2">Công ty</th>
              <th className="px-3 py-2">Khách hàng mỗi công ty</th>
              <th className="px-3 py-2">Ngày tạo</th>
            </tr>
          </thead>
          <tbody>
            {data?.data.map((u) => (
              <tr key={u.user_id} className="border-t align-top" data-testid="user-row">
                <td className="px-3 py-2 font-medium">{u.email}</td>
                <td className="px-3 py-2">
                  <select
                    aria-label={`Gói của ${u.email}`}
                    className="h-9 rounded-md border bg-background px-2"
                    value={u.plan}
                    disabled={saving === u.email}
                    onChange={(e) => void change(u, { plan: e.target.value as PlanId })}
                  >
                    {PLAN_IDS.map((p) => (
                      <option key={p} value={p}>
                        {PLAN_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Bật gói của ${u.email}`}
                      checked={u.enabled}
                      disabled={saving === u.email}
                      onChange={(e) => void change(u, { enabled: e.target.checked })}
                    />
                    {!u.enabled && u.plan !== "free" && <span className="text-xs text-destructive">về Free</span>}
                  </label>
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      aria-label={`Hạn gói của ${u.email}`}
                      className="h-9 rounded-md border bg-background px-2"
                      value={u.plan_expires_at ? u.plan_expires_at.slice(0, 10) : ""}
                      disabled={saving === u.email}
                      onChange={(e) =>
                        e.target.value && void change(u, { expires_at: new Date(`${e.target.value}T23:59:59`).toISOString() })
                      }
                    />
                    {u.plan_expires_at && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Xoá hạn gói của ${u.email}`}
                        disabled={saving === u.email}
                        onClick={() => void change(u, { expires_at: null })}
                      >
                        Xoá hạn
                      </Button>
                    )}
                    {u.expired && <span className="text-xs text-destructive">đã hết hạn, tính Free</span>}
                  </div>
                </td>
                <td className="px-3 py-2">{u.company_count}</td>
                <td className="px-3 py-2">
                  {u.companies.length === 0
                    ? "—"
                    : u.companies.map((c) => (
                        <div key={c.id}>
                          {c.name}: {c.contacts_unlimited ? "không giới hạn" : (c.contacts ?? "?")}
                        </div>
                      ))}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">{dateVi(u.created_at)}</td>
              </tr>
            ))}
            {data && data.data.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                  Không có người dùng nào khớp.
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
        <span className="text-muted-foreground">{data ? `${data.total.toLocaleString("vi-VN")} người dùng` : ""}</span>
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
