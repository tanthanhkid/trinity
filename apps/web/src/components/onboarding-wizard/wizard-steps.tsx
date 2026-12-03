"use client"

import { orgFeatureText } from "@/lib/org-feature-text"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { useState, type ReactNode } from "react"
import { Briefcase, Building2, GraduationCap, Loader2, Stethoscope, Store, type LucideIcon } from "lucide-react"
import {
  INDUSTRY_KEYS,
  INDUSTRY_PRESETS,
  LOCKED_FEATURES,
  ORG_FEATURES,
  ORG_FEATURE_GROUPS,
  ORG_FEATURE_KEYS,
  type IndustryKey,
  type OrgFeatureKey,
} from "@trinity/rbac"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import apiClient, { getApiErrorMessage } from "@/lib/api-client"
import { goToFacebookDialog, useFacebookPageMutations, useFacebookPages, useFacebookStatus } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { useSettingsOptions } from "@/hooks/use-settings-options"
import { SocialComposer } from "@/app/(dashboard)/marketing/_components/social/social-composer"
import { cn } from "@/lib/utils"
import { usePermissions } from "@/lib/rbac"
import type { WizardStepKey } from "@/hooks/use-onboarding-wizard"

const ICONS: Record<string, LucideIcon> = { GraduationCap, Store, Stethoscope, Building2, Briefcase }

/** Bước 1: chọn loại doanh nghiệp (4 mẫu có sẵn + Khác). */
function StepIndustry({ industry, onSelect, built }: { industry: IndustryKey | null; onSelect: (k: IndustryKey) => void; built: boolean }) {
  return (
    <div className="space-y-3" data-testid="step-industry">
      <div role="radiogroup" aria-label="Loại doanh nghiệp" className="grid gap-3 sm:grid-cols-2">
        {INDUSTRY_KEYS.map((key) => {
          const p = INDUSTRY_PRESETS[key]
          const Icon = ICONS[p.icon] ?? Briefcase
          const on = industry === key
          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={built}
              onClick={() => onSelect(key)}
              data-testid={`industry-${key}`}
              className={cn(
                "flex min-h-24 items-start gap-3 rounded-2xl border bg-background p-4 text-left transition-colors hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-70",
                on && "border-primary bg-accent/50 ring-2 ring-primary/40",
              )}
            >
              <Icon className="mt-0.5 size-6 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0">
                <span className="block font-medium">{p.label}</span>
                <span className="block text-sm text-muted-foreground">{p.description}</span>
              </span>
            </button>
          )
        })}
      </div>
      {built && <p className="text-sm text-muted-foreground">Hệ thống đã được dựng nên không đổi loại doanh nghiệp ở đây được. Muốn thêm bảng riêng, vào Cài đặt sau.</p>}
    </div>
  )
}

/** Bước 2: chọn phân hệ (tick sẵn theo ngành), bộ cơ bản luôn bật. */
function StepModules({ industry, features, onChange, built }: { industry: IndustryKey | null; features: OrgFeatureKey[]; onChange: (f: OrgFeatureKey[]) => void; built: boolean }) {
  const aiOn = useAiAgentEnabled()
  const preset = industry ? INDUSTRY_PRESETS[industry] : null
  const toggle = (key: OrgFeatureKey, next: boolean) => onChange(next ? [...new Set([...features, key])] : features.filter((k) => k !== key))
  return (
    <div className="space-y-4" data-testid="step-modules">
      {preset && (
        <p className="rounded-lg bg-muted p-3 text-sm">
          <b>{preset.label}.</b> Đã chọn sẵn các phân hệ hay dùng. Bạn thêm hoặc bớt tuỳ ý; sau này đổi lại ở Cài đặt › Phân hệ khác.
          {preset.template ? " Khi dựng, Trinity tạo luôn các danh sách của ngành này." : ""}{" "}
          Nếu công ty chưa có dữ liệu, Trinity thêm vài dòng mẫu để bạn xem thử; dữ liệu mẫu tự mất khi bạn thêm khách hoặc dòng dữ liệu thật đầu tiên.
        </p>
      )}
      {ORG_FEATURE_GROUPS.map((group) => {
        const keys = ORG_FEATURE_KEYS.filter((k) => ORG_FEATURES[k].group === group.key)
        return (
          <section key={group.key} aria-labelledby={`wiz-group-${group.key}`} className="space-y-2">
            <h3 id={`wiz-group-${group.key}`} className="text-sm font-semibold">{group.label}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {keys.map((key) => {
                const locked = (LOCKED_FEATURES as readonly string[]).includes(key)
                const on = locked || features.includes(key)
                return (
                  <label
                    key={key}
                    htmlFor={`wiz-feature-${key}`}
                    className={cn("flex min-h-14 cursor-pointer items-start justify-between gap-3 rounded-xl border p-3", on && "border-primary/40 bg-accent/30", (built || locked) && "cursor-default")}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">
                        {orgFeatureText(key, aiOn).label}
                        {locked && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 align-middle text-[11px] font-normal text-muted-foreground">Cơ bản</span>}
                      </span>
                      <span className="block text-xs text-muted-foreground">{orgFeatureText(key, aiOn).description}</span>
                    </span>
                    <Switch id={`wiz-feature-${key}`} checked={on} disabled={locked || built} onCheckedChange={(v) => toggle(key, v)} />
                  </label>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}

/** Bước 3: thêm khách đầu tiên bằng form ngắn (không cần AI). */
/** Bỏ khoảng trắng, gạch ngang, dấu chấm, ngoặc trước khi kiểm số điện thoại (0912 345 678, +84 912-345-678…). */
export function normalizePhoneInput(v: string): string {
  return v.replace(/[\s\-.()]/g, "")
}

function StepData({ canSkip, hasSamples }: { canSkip: boolean; hasSamples: boolean }) {
  const aiOn = useAiAgentEnabled()
  const { can } = usePermissions()
  const canCreate = can("contacts.create")
  const sources = useSettingsOptions("contact_source")
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const source = sources.data?.find((o) => o.value === "other") ?? sources.data?.[0]

  const submit = async () => {
    setError(null)
    setAdded(null)
    if (!name.trim()) return setError("Bạn nhập tên khách giúp mình nhé.")
    const clean = normalizePhoneInput(phone)
    if (!/^(0\d{9}|\+84\d{9})$/.test(clean)) return setError("Số điện thoại chưa đúng: cần 10 số bắt đầu bằng 0 (ví dụ 0912345678) hoặc dạng +84 kèm 9 số.")
    if (!source) return setError("Chưa tải được danh sách nguồn khách, bạn thử lại sau ít giây.")
    setBusy(true)
    try {
      await apiClient.post("/contacts", { phone: clean, full_name: name.trim(), source_id: source.id })
      setAdded(name.trim())
      setName("")
      setPhone("")
    } catch (err) {
      setError(getApiErrorMessage(err, "Chưa thêm được khách, bạn thử lại."))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4" data-testid="step-data">
      {hasSamples ? (
        <p className="text-sm">Trinity đang có vài dòng <b>dữ liệu mẫu</b> để bạn xem thử. Thêm khách hàng thật đầu tiên, dữ liệu mẫu sẽ tự biến mất.</p>
      ) : (
        <p className="text-sm">Thêm khách hàng thật đầu tiên của công ty để bắt đầu theo dõi.</p>
      )}
      {!canCreate ? (
        <p className="rounded-lg bg-muted p-3 text-sm" data-testid="no-create-contact">Tài khoản của bạn chưa được thêm khách hàng. Bấm “Bỏ qua bước này” để vào Trinity, quản trị viên sẽ cấp quyền hoặc thêm khách giúp bạn.</p>
      ) : (
      <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="wiz-contact-name">Tên khách (bắt buộc)</Label>
          <Input id="wiz-contact-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Nguyễn Văn An" autoComplete="off" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wiz-contact-phone">Số điện thoại</Label>
          <Input id="wiz-contact-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0912345678" inputMode="tel" autoComplete="off" />
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {added && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" data-testid="contact-added">Đã thêm “{added}”. Bấm “Tôi đã làm xong” để đi tiếp.</p>}
      <Button type="button" onClick={submit} disabled={busy || !name.trim() || !phone.trim()} data-testid="add-contact">
        {busy && <Loader2 className="animate-spin" aria-hidden />} Thêm khách
      </Button>
      </>
      )}
      {aiOn && canSkip && can("contacts.create") && <p className="text-sm text-muted-foreground" data-testid="import-hint">Có sẵn danh sách trong Excel hoặc Google Sheet? Bấm “Bỏ qua bước này”, rồi gửi file cho trợ lý AI để nhập vào Trinity.</p>}
    </div>
  )
}

/** Một bấm: đăng nhập Facebook, chọn Page; Trinity tự nối Page, đăng ký nhận tin và bật nhận tin. Xong quay lại đúng bước này. */
function FacebookConnect() {
  const status = useFacebookStatus(true)
  const { connect } = useFacebookPageMutations()
  const [error, setError] = useState<string | null>(null)
  const ready = !!status.data?.configured && !!status.data.secret_key_configured
  const go = () => {
    setError(null)
    connect.mutate(undefined, { onSuccess: goToFacebookDialog, onError: (e) => setError(getApiErrorMessage(e, "Chưa mở được hộp thoại Facebook, bạn thử lại sau ít giây.")) })
  }
  return (
    <div className="space-y-2 rounded-xl border bg-background p-4" data-testid="wizard-facebook">
      <p className="text-sm">Bấm nút dưới, đăng nhập Facebook và chọn các Fanpage bạn quản lý. Trinity tự nối Fanpage và bật nhận tin nhắn, bình luận; bạn không phải làm thêm gì.</p>
      <Button type="button" onClick={go} disabled={!ready || connect.isPending} className="max-sm:h-11" data-testid="wizard-facebook-connect">
        {connect.isPending && <Loader2 className="animate-spin" aria-hidden />} Kết nối Facebook
      </Button>
      {status.data && !ready && <p className="text-sm text-muted-foreground" data-testid="wizard-facebook-unavailable">Kết nối Facebook chưa sẵn sàng trên hệ thống này, bạn bấm “Để sau” và làm lại ở mục Kết nối.</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  )
}

/** «Trinity đang kiểm từng Fanpage»: Page đã nối và từng việc đã chạy được (chỉ trường API thật). */
function ConnectedPages() {
  const { can } = usePermissions()
  const status = useFacebookStatus(true)
  const pages = useFacebookPages(can("integrations.webhooks"))
  const live = (pages.data ?? []).filter((p) => !p.disconnected)
  if (live.length === 0) return null
  const comments = status.data?.comment_automation === true
  const bad = (p: (typeof live)[number]) => p.token_status === "invalid" || p.token_status === "expired"
  const row = (ok: boolean, label: string, text: string) => (
    <li className="flex items-start gap-2 text-sm">
      <span aria-hidden className={cn("mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[11px] font-bold", ok ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>{ok ? "✓" : "–"}</span>
      <span><b>{label}</b> — {text}</span>
    </li>
  )
  return (
    <div className="space-y-3 rounded-xl border bg-background p-4" aria-live="polite" data-testid="wizard-fb-pages">
      <h3 className="text-sm font-semibold">Fanpage đã nối</h3>
      {live.map((p) => (
        <div key={p.id} className="space-y-1.5">
          <p className="text-sm font-medium">{p.name}{bad(p) && <span className="ml-2 text-red-600">Mất quyền — bấm «Kết nối Facebook» để nối lại</span>}</p>
          <ul className="space-y-1">
            {row(!bad(p) && p.subscribed, "Nhận tin nhắn", !bad(p) && p.subscribed ? "đã bật" : "chưa bật")}
            {row(!bad(p) && p.subscribed && comments, "Nhận bình luận", !bad(p) && p.subscribed && comments ? "đã bật" : "chưa bật")}
            {row(!bad(p) && p.posting === "on", "Đăng bài", p.posting !== "on" ? "chưa cấp (không bắt buộc)" : bad(p) ? "mất quyền" : "đã có quyền")}
          </ul>
        </div>
      ))}
    </div>
  )
}

function StepChannels() {
  return (
    <div className="space-y-4">
      <FacebookConnect />
      <ConnectedPages />
    </div>
  )
}

function StepPost({ onGoChannels }: { onGoChannels: () => void }) {
  const [sent, setSent] = useState(false)
  return (
    <div className="space-y-4">
      <p className="text-sm">Soạn một bài, chọn kênh rồi bấm <b>Đăng ngay</b>. Bài sẽ lên kênh thật của công ty, nên viết nội dung bạn muốn khách thấy.</p>
      {sent && <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" role="status">Đã gửi bài đi đăng. Chờ khoảng nửa phút rồi bấm “Tôi đã làm xong”.</p>}
      <SocialComposer onCreated={() => setSent(true)} onGoChannels={onGoChannels} />
    </div>
  )
}

export const STEP_TEXT: Record<WizardStepKey, { title: string; why: string }> = {
  industry: {
    title: "Công ty bạn làm nghề gì?",
    why: "Chọn loại doanh nghiệp gần nhất, Trinity dựng sẵn các danh sách và màn hình hợp với nghề đó. Không có loại nào hợp thì chọn Khác.",
  },
  modules: {
    title: "Chọn các phân hệ bạn muốn dùng",
    why: "Phân hệ nào bật thì hiện ở menu, phân hệ nào tắt thì ẩn cho gọn. Bấm Dựng hệ thống là xong, bạn đổi lại được bất cứ lúc nào.",
  },
  data: {
    title: "Thêm khách hàng đầu tiên",
    why: "Đưa một khách thật vào để bắt đầu theo dõi.",
  },
  channels: {
    title: "Nối Facebook và chọn Fanpage",
    why: "Tin nhắn và bình luận của các Fanpage này về chung một hộp thư; khách nhắn Fanpage tự thành khách hàng.",
  },
  post: {
    title: "Đăng bài đầu tiên",
    why: "Thử đăng một bài lên kênh vừa nối để chắc mọi thứ chạy đúng.",
  },
}

export interface StepContext {
  industry: IndustryKey | null
  onIndustry: (k: IndustryKey) => void
  features: OrgFeatureKey[]
  onFeatures: (f: OrgFeatureKey[]) => void
  /** Công ty đã dựng rồi (không đổi ngành/phân hệ ở đây nữa). */
  built: boolean
  /** Máy chủ cho phép bỏ qua bước đang xem. */
  canSkip: boolean
  /** Hiện còn bản ghi mẫu thật sự (từ máy chủ). */
  hasSamples: boolean
}

export function StepBody({ step, onGoChannels, ctx }: { step: WizardStepKey; onGoChannels: () => void; ctx: StepContext }): ReactNode {
  switch (step) {
    case "industry":
      return <StepIndustry industry={ctx.industry} onSelect={ctx.onIndustry} built={ctx.built} />
    case "modules":
      return <StepModules industry={ctx.industry} features={ctx.features} onChange={ctx.onFeatures} built={ctx.built} />
    case "data":
      return <StepData canSkip={ctx.canSkip} hasSamples={ctx.hasSamples} />
    case "channels":
      return <StepChannels />
    case "post":
      return <StepPost onGoChannels={onGoChannels} />
  }
}
