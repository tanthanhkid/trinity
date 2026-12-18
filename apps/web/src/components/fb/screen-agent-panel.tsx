"use client"

import { useState } from "react"
import { Check, Copy, ExternalLink, Sparkles, X } from "lucide-react"
import { toast } from "sonner"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useIsMobile } from "@/hooks/use-mobile"
import { usePermissions } from "@/lib/rbac"
import { useAiConnections } from "@/app/(dashboard)/settings/_components/integrations/use-ai-connections"
import { cn } from "@/lib/utils"
import { useAgentStore } from "./screen-agent"

/** Ngăn «Nhờ Agent …» của màn đang mở (mô tả cách chạy: `./screen-agent.tsx`). Layout nạp riêng file này (next/dynamic). */
function CopyAsk({ text, context }: { text: string; context: string }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${text}\n\n(${context})`)
      setDone(true)
      toast.success("Đã chép — dán vào trợ lý AI đã nối với Trinity")
      setTimeout(() => setDone(false), 2000)
    } catch {
      toast.error("Không chép được — chọn và chép câu này bằng tay")
    }
  }
  return (
    <li className="fb-agent-ask">
      <p>{text}</p>
      <button type="button" onClick={copy} className="fb-agent-mini" aria-label={`Chép câu nhờ: ${text}`}>
        {done ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        {done ? "Đã chép" : "Chép"}
      </button>
    </li>
  )
}

/** Có trợ lý AI nào của người dùng đang nối không (chỉ đọc kết nối của chính mình). */
function useHasAiAssistant(enabled: boolean) {
  const { can } = usePermissions()
  const allowed = enabled && can("integrations.ai_connect")
  const q = useAiConnections(false, allowed)
  return { allowed, connected: (q.data ?? []).length > 0, loading: allowed && q.isLoading }
}

/** Ngăn agent — đặt một lần ở layout. */
export function ScreenAgentPanel() {
  const def = useAgentStore((s) => s.def)
  const open = useAgentStore((s) => s.open)
  const setOpen = useAgentStore((s) => s.setOpen)
  const isMobile = useIsMobile()
  const [tab, setTab] = useState<"lam" | "biet">("lam")
  const ai = useHasAiAssistant(open && !!def)
  if (!def) return null
  const context = `Đang ở màn «${def.name}» trên Trinity`
  return (
    <>
    {/* Điện thoại: nút nổi góc trái — đặt ở layout, NGOÀI thanh trên (thanh trên có backdrop-filter giữ fixed con). */}
    {!open && (
      <button type="button" onClick={() => setOpen(true)} aria-label={`Nhờ Agent ${def.name}`} className="fb-agent-fab">
        <Sparkles className="size-5" aria-hidden />
      </button>
    )}
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        className={cn("fb-agent-panel", isMobile ? "max-h-[85dvh]" : "w-[360px] sm:max-w-[360px]")}
        showCloseButton={false}
      >
        <SheetHeader className="fb-agent-head">
          <span className="fb-agent-icon" aria-hidden><Sparkles className="size-4" /></span>
          <div className="min-w-0 flex-1">
            <SheetTitle>Agent {def.name}</SheetTitle>
            <SheetDescription>{def.role}</SheetDescription>
          </div>
          <button type="button" onClick={() => setOpen(false)} aria-label="Đóng agent" className="fb-agent-close">
            <X className="size-4" />
          </button>
        </SheetHeader>
        <div role="tablist" aria-label="Agent" className="fb-seg mx-4">
          <button type="button" role="tab" aria-selected={tab === "lam"} onClick={() => setTab("lam")} className="fb-seg-item">Nhờ làm</button>
          <button type="button" role="tab" aria-selected={tab === "biet"} onClick={() => setTab("biet")} className="fb-seg-item">Agent làm được gì</button>
        </div>
        <div className="fb-agent-body">
          {tab === "lam" ? (
            <>
              {def.actions.length > 0 && (
                <section aria-labelledby="ag-ngay">
                  <h3 id="ag-ngay" className="fb-agent-h">Làm ngay</h3>
                  <ul className="fb-agent-list">
                    {def.actions.map((a) => (
                      <li key={a.label}>
                        {a.href ? (
                          <Link href={a.href} onClick={() => setOpen(false)} className="fb-agent-act">
                            <b>{a.label}</b>
                            {a.hint && <small>{a.hint}</small>}
                          </Link>
                        ) : (
                          <button type="button" onClick={() => { a.onClick?.(); setOpen(false) }} className="fb-agent-act">
                            <b>{a.label}</b>
                            {a.hint && <small>{a.hint}</small>}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {def.asks.length > 0 && (
                <section aria-labelledby="ag-ai">
                  <h3 id="ag-ai" className="fb-agent-h">Nhờ trợ lý AI của bạn</h3>
                  {ai.loading ? null : ai.connected ? (
                    <>
                      <p className="fb-agent-p">Chép câu dưới đây vào trợ lý AI bạn đã nối với Trinity. Trợ lý làm theo đúng quyền của bạn; gửi tin và đăng bài luôn hỏi lại trước.</p>
                      <ul className="fb-agent-list">{def.asks.map((t) => <CopyAsk key={t} text={t} context={context} />)}</ul>
                    </>
                  ) : (
                    <div className="fb-agent-connect">
                      <p className="fb-agent-p">Việc cần soạn chữ, phân tích hay dựng nhiều bước sẽ do trợ lý AI của bạn (ChatGPT, Claude, Gemini…) làm. Nối một lần là dùng được ở mọi màn.</p>
                      {ai.allowed ? (
                        <Link href="/connections?muc=ai" onClick={() => setOpen(false)} className="fb-agent-mini">
                          <ExternalLink className="size-4" aria-hidden /> Nối trợ lý AI (Cài đặt nâng cao)
                        </Link>
                      ) : (
                        <p className="fb-agent-p">Nhờ quản trị viên cấp quyền nối trợ lý AI cho bạn.</p>
                      )}
                    </div>
                  )}
                </section>
              )}
            </>
          ) : (
            <>
              <section>
                <h3 className="fb-agent-h">Làm được</h3>
                <ul className="fb-agent-bullets">{def.can.map((t) => <li key={t}>{t}</li>)}</ul>
              </section>
              <section>
                <h3 className="fb-agent-h">Giới hạn</h3>
                <ul className="fb-agent-bullets">{def.limits.map((t) => <li key={t}>{t}</li>)}</ul>
              </section>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
    </>
  )
}
