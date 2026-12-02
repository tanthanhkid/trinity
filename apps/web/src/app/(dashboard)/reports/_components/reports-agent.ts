import type { AgentAction, ScreenAgentDef } from "@/components/fb/screen-agent"

/** Agent Báo cáo (thiết kế): «Làm ngay» mở đúng bảng số người xem được; câu hỏi số liệu nhờ trợ lý AI của khách. */
const AGENT_JUMPS: Record<string, string> = {
  overview: "Xem tổng quan",
  customers: "Xem báo cáo khách hàng",
  "employee-performance": "Xem hiệu suất nhân viên (xuất Excel)",
  custom: "Tạo báo cáo tuỳ chỉnh",
}
export function reportsAgent(visible: readonly string[], open: (tab: string) => void): ScreenAgentDef {
  const actions: AgentAction[] = visible.filter((v) => AGENT_JUMPS[v]).map((v) => ({ label: AGENT_JUMPS[v], onClick: () => open(v) }))
  return {
    name: "Báo cáo",
    role: "Trả lời số liệu và giải thích",
    actions,
    asks: [
      "Tuần này luật trả lời bình luận nào mang về nhiều khách mới nhất?",
      "Nhân viên nào trả lời khách chậm nhất tuần qua, chậm bao lâu?",
      "So với tuần trước, số khách mới tăng hay giảm và vì sao?",
    ],
    can: ["Trả lời câu hỏi về số, kèm khoảng ngày", "Giải thích vì sao số tăng/giảm", "Tạo báo cáo tuỳ chỉnh"],
    limits: ["Không sửa số liệu gốc", "Không đoán khi thiếu dữ liệu — nói rõ thiếu gì", "Chỉ thấy số bạn được phép xem"],
  }
}
