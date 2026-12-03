"use client"

import { useEffect, useState } from "react"
import { create } from "zustand"
import { Check, Copy, ExternalLink, Sparkles, X } from "lucide-react"
import { toast } from "sonner"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useIsMobile } from "@/hooks/use-mobile"
import { usePermissions } from "@/lib/rbac"
import { useAiConnections } from "@/app/(dashboard)/settings/_components/integrations/use-ai-connections"
import { cn } from "@/lib/utils"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"

/**
 * «Nhờ Agent …» — mỗi màn một agent chuyên biệt, THU GỌN mặc định (thiết kế 12/2026): chỉ một nút trên thanh trên
 * (⌘J; điện thoại: nút nổi góc trái), bấm mới mở ngăn phải / sheet dưới.
 *
 * Cách chạy (phương án «lai», giữ luật Trinity không gọi AI bằng khoá máy chủ):
 *  - «Làm ngay»: việc KHÔNG cần AI — luật/mẫu có sẵn trong Trinity (Thư viện mẫu, chạy thử luật, gợi ý giờ đăng,
 *    lọc khách…). Mỗi mục là một đường dẫn/hành động thật của màn, không có số liệu mẫu.
 *  - «Nhờ trợ lý AI của bạn»: việc cần AI chạy bằng trợ lý AI của chính khách đã nối với Trinity (ChatGPT, Claude…):
 *    Trinity soạn sẵn câu nhờ kèm ngữ cảnh màn, khách chép sang trợ lý; trợ lý làm qua công cụ Trinity theo đúng
 *    quyền của khách. Chưa nối ⇒ hướng dẫn nối MỘT lần ở Kết nối › Trợ lý AI (Cài đặt nâng cao). Không hàng đợi việc.
 */
export interface AgentAction {
  label: string
  hint?: string
  href?: string
  onClick?: () => void
}

export interface ScreenAgentDef {
  /** Tên trên nút: «Nhờ Agent {name}». */
  name: string
  /** Một câu: agent này lo việc gì. */
  role: string
  actions: readonly AgentAction[]
  /** Câu nhờ trợ lý AI soạn sẵn (chép nguyên văn). */
  asks: readonly string[]
  /** Tab «Agent này làm được gì». */
  can: readonly string[]
  limits: readonly string[]
}

interface AgentStore {
  def: ScreenAgentDef | null
  open: boolean
  setDef: (d: ScreenAgentDef | null) => void
  setOpen: (o: boolean) => void
}

export const useAgentStore = create<AgentStore>((set) => ({
  def: null,
  open: false,
  setDef: (def) => set({ def }),
  setOpen: (open) => set({ open }),
}))

/** Màn khai agent của mình; rời màn ⇒ gỡ (màn không có agent riêng thì không có nút). Máy chủ tắt AI agent ⇒ như không khai. */
export function useScreenAgent(screenDef: ScreenAgentDef | null) {
  const on = useAiAgentEnabled()
  const def = on ? screenDef : null
  const setDef = useAgentStore((s) => s.setDef)
  // Cập nhật nội dung mỗi lần đổi (không đóng ngăn đang mở); chỉ gỡ + đóng khi rời màn / đổi sang agent khác.
  useEffect(() => {
    setDef(def)
  }, [def, setDef])
  const name = def?.name ?? null
  useEffect(() => {
    if (name === null) return
    return () => {
      setDef(null)
      useAgentStore.getState().setOpen(false)
    }
  }, [name, setDef])
}

/** Nút trên thanh trên. Màn không khai agent ⇒ không hiện. */
export function AgentTopbarButton() {
  const def = useAgentStore((s) => s.def)
  const open = useAgentStore((s) => s.open)
  const setOpen = useAgentStore((s) => s.setOpen)
  useEffect(() => {
    if (!def) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault()
        setOpen(!useAgentStore.getState().open)
      }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [def, setOpen])
  if (!def) return null
  return (
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-keyshortcuts="Control+J Meta+J"
        aria-label={`Nhờ Agent ${def.name}`}
        title={`Nhờ Agent ${def.name} (Ctrl/⌘+J)`}
        className="fb-agent-btn max-sm:hidden"
      >
        <Sparkles className="size-4" aria-hidden />
        <span className="truncate">Nhờ Agent {def.name}</span>
        <kbd className="fb-kbd">⌘J</kbd>
      </button>
  )
}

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
