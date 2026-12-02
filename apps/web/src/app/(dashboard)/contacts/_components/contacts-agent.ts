import type { AgentAction, ScreenAgentDef } from "@/components/fb/screen-agent"

/**
 * Agent Khách hàng (thiết kế «Khách hàng» + «Hồ sơ khách»): «Làm ngay» chỉ là thao tác thật của màn (lọc khách nóng, mở gửi
 * tin, xuất Excel…) — không AI. Việc cần AI (soạn, phân tích, chấm điểm hàng loạt) là câu nhờ trợ lý AI của chính khách.
 * Gắn tag tự do, gộp khách trùng chưa có trong mã ⇒ không hứa ở đây.
 */
export interface ContactsAgentOptions {
  /** Có chấm điểm khách nóng (`lead_scoring`). */
  hot: boolean
  /** Thấy tab «Phân khúc & gửi tin». */
  broadcast: boolean
  /** Xuất Excel (quyền `contacts.export`) — gọi bản mới nhất qua ref, def vẫn ổn định. */
  onExport?: () => void
  /** Quyền thêm khách. */
  create: boolean
}

export function contactsAgent(o: ContactsAgentOptions): ScreenAgentDef {
  const actions: AgentAction[] = []
  if (o.hot) actions.push({ label: "Lọc khách nóng", hint: "Khách có điểm nóng cao, nên liên hệ trước", href: "/contacts?lead_label=hot" })
  if (o.broadcast) actions.push({ label: "Gửi tin cho khách vừa nhắn", hint: "Khách nhắn Fanpage trong 24 giờ qua", href: "/marketing/chien-dich/messenger" })
  if (o.onExport) actions.push({ label: "Xuất danh sách ra Excel", hint: "Theo bộ lọc đang áp", onClick: o.onExport })
  if (o.create) actions.push({ label: "Thêm khách", href: "/contacts/new" })
  return {
    name: "Khách hàng",
    role: "Lọc khách, chấm khách nóng, giao người phụ trách",
    actions,
    asks: [
      "Khách nào hỏi giá từ 3 lần trở lên trong 7 ngày mà chưa mua? Liệt kê kèm số điện thoại",
      "Giao các khách chưa có người phụ trách cho nhân viên đang ít khách nhất",
      "Chấm lại điểm khách nóng cho khách mới trong tuần và nói lý do",
    ],
    can: ["Đổi giai đoạn, giao người phụ trách", "Chấm điểm khách nóng kèm lý do", "Lọc và xuất danh sách khách"],
    limits: ["Không xoá khách", "Chỉ thấy khách bạn được phép xem", "Gửi tin luôn hỏi lại bạn trước"],
  }
}
