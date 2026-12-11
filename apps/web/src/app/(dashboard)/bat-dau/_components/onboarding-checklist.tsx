"use client"

import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { useState } from "react"
import { ArrowLeft, ArrowRight, Bot, Check, CheckCircle2, Circle, Copy, DatabaseZap, PartyPopper, PlugZap, Send, Shapes, type LucideIcon } from "lucide-react"
import { toast } from "sonner"
import type { OrgFeatureKey, Permission } from "@trinity/rbac"
import { Button, buttonVariants } from "@/components/ui/button"
import { useOrgFeatures } from "@/hooks/use-org-features"
import type { OnboardingProgress } from "@/hooks/use-onboarding"
import { usePermissions } from "@/lib/rbac"
import { cn } from "@/lib/utils"
import { SETUP_PROMPTS } from "./setup-prompts"
import { setOnboardingSkipped, useOnboardingSkipped } from "@/lib/onboarding-skip"
import "@/styles/onboarding-wizard.css"

type Action =
  | { kind: "link"; href: string; label: string; permission?: Permission; feature?: OrgFeatureKey }
  | { kind: "copy"; prompt: string; label: string }

interface Step {
  key: string
  title: string
  body: string
  done: (p: OnboardingProgress) => boolean
  /** Bước tính chung cả công ty — có thể đồng nghiệp đã làm, nên nói rõ khi hiện dấu xong. */
  shared?: boolean
  /** Ai làm được bước này — thiếu quyền thì báo nhờ quản trị viên thay vì đưa nút dẫn tới lỗi. */
  permission?: Permission
  feature?: OrgFeatureKey
  actions: readonly Action[]
  /** Bước chỉ có nghĩa khi máy chủ bật AI agent (nối trợ lý, nhờ AI dựng). */
  ai?: boolean
  /** Lời khi AI agent tắt (thiếu ⇒ `body`); nút «Chép câu mẫu» cũng bị bỏ khi tắt. */
  bodyNoAi?: string
}

const promptText = (key: string) => SETUP_PROMPTS.find((p) => p.key === key)?.text ?? ""

const STEPS: readonly Step[] = [
  {
    key: "ai",
    title: "Kết nối Claude với Trinity",
    body: "Nối Claude với Trinity, mất khoảng hai phút. Từ đó bạn ra lệnh cho Trinity ngay trong khung chat quen thuộc.",
    done: (p) => p.ai_connected,
    ai: true,
    actions: [{ kind: "link", href: "#ket-noi-ai", label: "Xem cách kết nối" }],
  },
  {
    key: "build",
    title: "Dựng quy trình đầu tiên",
    body: "Làm sau bước 1. Chép câu mẫu, dán vào khung chat với trợ lý AI. AI hỏi bạn vài câu về cách công ty đang làm rồi dựng danh sách, màn hình và các bước xử lý cho bạn.",
    done: (p) => p.workspace_built,
    shared: true,
    ai: true,
    permission: "custom_objects.manage",
    actions: [{ kind: "copy", prompt: promptText("build"), label: "Chép câu mẫu" }],
  },
  {
    key: "data",
    title: "Đưa dữ liệu đang có vào",
    body: "Đang theo dõi khách bằng Google Sheet hay Excel? Gửi file cho trợ lý AI, AI xếp từng cột vào đúng chỗ rồi nhập giúp bạn. Cũng có thể thêm khách tay. Dữ liệu chỉ người trong công ty bạn xem được.",
    bodyNoAi: "Thêm những khách đang theo dõi vào Trinity. Dữ liệu chỉ người trong công ty bạn xem được.",
    done: (p) => p.has_data,
    shared: true,
    actions: [
      { kind: "copy", prompt: promptText("import"), label: "Chép câu mẫu" },
      { kind: "link", href: "/contacts", label: "Thêm khách tay", permission: "contacts.create", feature: "contacts" },
    ],
  },
  {
    key: "channels",
    title: "Kết nối Fanpage",
    body: "Nối Fanpage Facebook của công ty để đăng bài từ Trinity. Bật nhận tin nhắn Fanpage để người nhắn vào Page tự thành khách hàng.",
    done: (p) => p.channel_linked,
    shared: true,
    actions: [
      { kind: "link", href: "/marketing/noi-dung/kenh", label: "Kết nối kênh đăng bài", permission: "social.manage", feature: "social_posting" },
      { kind: "link", href: "/connections?muc=facebook", label: "Nhận tin nhắn Fanpage", permission: "integrations.webhooks", feature: "facebook_page" },
    ],
  },
  {
    key: "post",
    title: "Đăng bài đầu tiên",
    body: "Soạn một bài, chọn kênh, bấm Đăng ngay. Hoặc nhờ trợ lý AI soạn và đăng giúp, AI cho bạn xem trước rồi mới đăng.",
    bodyNoAi: "Soạn một bài, chọn kênh, bấm Đăng ngay.",
    done: (p) => p.first_post,
    shared: true,
    permission: "social.post",
    feature: "social_posting",
    actions: [{ kind: "link", href: "/marketing/noi-dung/soan", label: "Soạn bài" }],
  },
]

async function copyPrompt(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success("Đã chép câu mẫu. Dán vào khung chat với trợ lý AI nhé.")
  } catch {
    toast.error("Không chép được, hãy bôi đen câu mẫu ở cuối trang để chép.")
  }
}

/** Các bước áp dụng cho công ty này: bỏ bước AI khi máy chủ tắt AI agent, bỏ bước/nút của tính năng đang tắt. */
export function visibleOnboardingSteps(features: ReturnType<typeof useOrgFeatures>["features"], ai: boolean): readonly Step[] {
  const source = ai ? STEPS : STEPS.filter((s) => !s.ai).map((s) => ({ ...s, body: s.bodyNoAi ?? s.body, actions: s.actions.filter((a) => a.kind !== "copy") }))
  return source.filter((s) => (!s.feature || features[s.feature] !== false) && s.actions.some((a) => a.kind === "copy" || !a.feature || features[a.feature] !== false))
}

const STEP_ICON: Record<string, LucideIcon> = { ai: Bot, build: Shapes, data: DatabaseZap, channels: PlugZap, post: Send }

/**
 * «Việc cần làm tiếp» dạng WIZARD: thanh bước ở trên, mỗi lúc một bước lớn có nút đi thẳng tới chỗ làm, «Bước trước / Bỏ qua /
 * Bước tiếp». Dấu xong lấy từ dữ liệu thật (`GET /setup/onboarding`); bỏ qua lưu trên máy. Xong hết (hoặc bỏ qua) ⇒ màn «Xong rồi»
 * và mục Bắt đầu tự ẩn khỏi menu (`useOnboardingDone`). Mọi bước vẫn nằm trong DOM (bước khác `hidden`) để đọc màn hình/test thấy đủ.
 */
export function OnboardingChecklist({ progress, ai = true }: { progress: OnboardingProgress | undefined; ai?: boolean }) {
  const { features } = useOrgFeatures()
  const { can } = usePermissions()
  const skipped = useOnboardingSkipped()
  const actionOk = (a: Action) => a.kind === "copy" || ((!a.feature || features[a.feature] !== false) && (!a.permission || can(a.permission)))
  const steps = visibleOnboardingSteps(features, ai)
  const isDone = (s: Step) => (progress ? s.done(progress) : false)
  const doneCount = steps.filter(isDone).length
  const settled = (s: Step) => isDone(s) || skipped.includes(s.key)
  const firstOpen = Math.max(0, steps.findIndex((s) => !settled(s)))
  const allSettled = steps.length > 0 && steps.every(settled)
  const [picked, setPicked] = useState<number | null>(null)
  const [review, setReview] = useState(false)
  const cur = Math.min(picked ?? firstOpen, Math.max(0, steps.length - 1))
  const showDone = allSettled && !review && picked === null
  const go = (i: number) => { setReview(true); setPicked(Math.max(0, Math.min(steps.length - 1, i))) }
  const next = () => {
    const after = steps.findIndex((s, i) => i > cur && !settled(s))
    if (after >= 0) go(after)
    else if (steps.every((s, i) => i === cur || settled(s))) { setPicked(null); setReview(false) }
    else go(cur + 1)
  }
  const skip = () => { setOnboardingSkipped(steps[cur].key, true); next() }
  const pct = steps.length ? Math.round((steps.filter(settled).length / steps.length) * 100) : 0

  return (
    <section aria-labelledby="viec-can-lam" className="obw space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="viec-can-lam" className="text-base font-semibold text-foreground">Việc cần làm tiếp</h2>
        <span className="text-sm text-muted-foreground" data-testid="onboarding-progress">Đã xong {doneCount}/{steps.length}</span>
      </div>
      <div className="obw-bar" role="progressbar" aria-label="Tiến độ hướng dẫn" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <ol className="obw-rail" aria-label="Các bước">
        {steps.map((s, i) => {
          const st = isDone(s) ? "done" : skipped.includes(s.key) ? "skip" : "todo"
          return (
            <li key={s.key}>
              <button type="button" className="obw-pill" data-state={st} aria-current={!showDone && i === cur ? "step" : undefined} onClick={() => go(i)}>
                <span className="obw-pill-n" aria-hidden>{st === "done" ? <Check className="size-3.5" /> : i + 1}</span>
                <span className="truncate">{s.title}</span>
              </button>
            </li>
          )
        })}
      </ol>

      {showDone && (
        <div className="obw-done" role="status" data-testid="onboarding-done">
          <span className="obw-done-ico" aria-hidden><PartyPopper className="size-7" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-lg font-semibold text-foreground">Xong rồi! Trinity đã sẵn sàng cho công ty bạn</p>
            <p className="mt-1 text-sm text-muted-foreground">Mục <b>Bắt đầu</b> đã được ẩn khỏi menu cho gọn. Cần xem lại thì bấm vào từng bước ở trên.</p>
          </div>
          <Link href="/dashboard" className={cn(buttonVariants(), "shrink-0")}>Vào Tổng quan <ArrowRight aria-hidden /></Link>
        </div>
      )}

      <ol className="space-y-0">
        {steps.map((s, i) => {
          const done = isDone(s)
          const allowed = !s.permission || can(s.permission)
          const actions = s.actions.filter(actionOk)
          const Icon = STEP_ICON[s.key] ?? Circle
          const active = !showDone && i === cur
          return (
            <li key={s.key} hidden={!active} className="obw-step" data-testid={`step-${s.key}`} data-done={done}>
              <div className="flex items-start gap-4">
                <span className="obw-step-ico" data-done={done || undefined} aria-hidden>{done ? <CheckCircle2 className="size-6" /> : <Icon className="size-6" />}</span>
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Bước {i + 1} / {steps.length}</p>
                  <p className={cn("text-lg font-semibold leading-snug", done && "text-muted-foreground")}>
                    <span className="sr-only">Bước {i + 1}: </span>{s.title}
                  </p>
                  {done ? (
                    <p className="obw-ok"><CheckCircle2 className="size-4" aria-label="Đã xong" />{s.shared ? "Công ty bạn đã làm xong bước này, có thể do đồng nghiệp làm." : "Bạn đã làm xong bước này."}</p>
                  ) : (
                    <Circle className="sr-only" aria-label="Chưa xong" />
                  )}
                  {!done && <p className="text-sm leading-relaxed text-muted-foreground">{s.body}</p>}
                  {!done && !allowed && <p className="text-sm text-amber-700">Bước này do quản trị viên của công ty làm. Bạn nhắn quản trị viên nhé.</p>}
                  {!done && allowed && actions.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {actions.map((a, j) =>
                        a.kind === "copy" ? (
                          <Button key={a.label} type="button" size="sm" variant={j === 0 ? "default" : "outline"} onClick={() => copyPrompt(a.prompt)}>
                            <Copy aria-hidden /> {a.label}
                          </Button>
                        ) : (
                          <Link key={a.href} href={a.href} className={cn(buttonVariants({ size: "sm", variant: j === 0 ? "default" : "outline" }))}>
                            {a.label}
                          </Link>
                        ),
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="obw-nav">
                <button type="button" className="obw-link" disabled={i === 0} onClick={() => go(i - 1)}><ArrowLeft className="size-4" aria-hidden />Bước trước</button>
                <span className="flex-1" />
                {!done && <button type="button" className="obw-link" onClick={skip}>Bỏ qua bước này</button>}
                <button type="button" className={cn(buttonVariants({ size: "sm", variant: done ? "default" : "outline" }))} onClick={next}>
                  {steps.every((x, k) => k === i || settled(x)) && (done || skipped.includes(s.key)) ? "Hoàn tất" : "Bước tiếp"}<ArrowRight aria-hidden />
                </button>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
