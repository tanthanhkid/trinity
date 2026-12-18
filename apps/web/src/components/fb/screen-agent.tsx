"use client"

import { useEffect } from "react"
import { create } from "zustand"
import { Sparkles } from "lucide-react"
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

// Ngăn agent (`ScreenAgentPanel`) ở `./screen-agent-panel.tsx`, layout nạp riêng (next/dynamic): không nằm trong JS tải
// lần đầu của mọi trang, chỉ nút trên thanh trên + store ở đây.
