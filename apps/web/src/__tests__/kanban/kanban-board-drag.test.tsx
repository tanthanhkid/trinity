/** Board Kanban: kéo thẻ → gửi đúng cột + thẻ trước/sau theo vị trí con trỏ; thả lại chỗ cũ thì không gọi máy chủ. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { KanbanCard } from "@/types/kanban"

// jsdom chưa có PointerEvent — dnd-kit cần `isPrimary`/`button` để nhận cú kéo chuột.
if (typeof window.PointerEvent === "undefined") {
  class PointerEventShim extends MouseEvent {
    isPrimary: boolean
    pointerId: number
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.isPrimary = init.isPrimary ?? true
      this.pointerId = init.pointerId ?? 1
    }
  }
  window.PointerEvent = PointerEventShim as unknown as typeof PointerEvent
}

const card = (id: number, column_id: number): KanbanCard =>
  ({
    id, code: `CV00${id}`, board_id: 1, column_id, position: id, title: `Thẻ ${id}`, description: null, contact_id: null,
    assignee_id: null, assignee_ids: [], created_by: 1, due_at: null, due_completed_at: null, priority: null, labels: [],
    attributes: {}, completed_at: null, created_at: "", updated_at: "", contact: null, is_overdue: false,
    checklist_total: 0, checklist_done: 0, comment_count: 0, attachment_count: 0,
  }) as KanbanCard

const cardsByColumn: Record<number, KanbanCard[]> = {}
const onOpenCard = vi.fn()
const move = vi.fn((_vars: unknown) => Promise.resolve({ wip_warning: null }))
const undoToasts = vi.hoisted(() => ({ list: [] as { message: string; onUndo: () => void }[] }))
vi.mock("@/components/ui/undo-toast", () => ({
  showUndoToast: (message: string, o: { onUndo: () => void }) => undoToasts.list.push({ message, onUndo: o.onUndo }),
}))
vi.mock("@/hooks/kanban/use-kanban-boards", () => ({
  useKanbanBoardDetail: () => ({
    isLoading: false,
    data: { id: 1, label_defs: [], columns: [{ id: 10, name: "Cần làm", color: null, wip_limit: null }, { id: 20, name: "Đang làm", color: null, wip_limit: null }] },
  }),
}))
vi.mock("@/hooks/kanban/use-kanban-cards", () => ({
  useKanbanCardsByColumn: (_b: number, columnId: number) => ({
    data: { pages: [{ cards: cardsByColumn[columnId] ?? [] }] }, isLoading: false, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(),
  }),
  useCreateKanbanCard: () => ({ mutate: vi.fn(), isPending: false }),
  useMoveKanbanCard: () => ({ mutateAsync: move }),
}))
vi.mock("@/hooks/kanban/use-kanban-columns", () => ({ useReorderKanbanColumns: () => ({ mutate: vi.fn() }) }))
vi.mock("@/hooks/kanban/use-kanban-user-roster", () => ({ useKanbanUserRoster: () => ({ data: [] }) }))
vi.mock("@/lib/rbac", () => ({ usePermissions: () => ({ can: () => true }) }))
vi.mock("@/components/kanban/kanban-card-dialog", () => ({ KanbanCardDialog: () => null }))

import { KanbanBoardView } from "@/components/kanban/kanban-board-view"

const rect = (left: number, top: number, w: number, h: number) =>
  ({ left, top, right: left + w, bottom: top + h, width: w, height: h, x: left, y: top, toJSON: () => ({}) }) as DOMRect

/** Đặt toạ độ: cột 10 ở x 0–280, cột 20 ở x 292–572; thẻ cao 80, cách nhau 8, bắt đầu y 0. */
function layout() {
  document.querySelectorAll<HTMLElement>("[data-board-column]").forEach((col) => {
    const left = col.dataset.boardColumn === "10" ? 0 : 292
    col.getBoundingClientRect = () => rect(left, 0, 280, 800)
    const list = col.querySelector<HTMLElement>("[data-board-list]")!
    list.getBoundingClientRect = () => rect(left, 0, 280, 800)
    list.querySelectorAll<HTMLElement>("[data-board-item]").forEach((el, i) => {
      el.getBoundingClientRect = () => rect(left, i * 88, 280, 80)
    })
  })
}

async function dragCard(title: string, to: { x: number; y: number }) {
  layout()
  const el = screen.getByText(title).closest("[data-board-item]")!.firstElementChild!
  fireEvent.pointerDown(el, { clientX: 20, clientY: 20, isPrimary: true, button: 0 })
  fireEvent.pointerMove(document, { clientX: 30, clientY: 25, isPrimary: true })
  fireEvent.pointerMove(document, { clientX: to.x, clientY: to.y, isPrimary: true })
  await new Promise((r) => requestAnimationFrame(() => r(null)))
  fireEvent.pointerUp(document, { clientX: to.x, clientY: to.y, isPrimary: true })
}

beforeEach(async () => {
  // dnd-kit chặn cú click ngay sau một cú kéo bằng listener `click` bắt ở pha capture, gỡ bằng setTimeout: chờ nó gỡ xong để
  // ca bấm thẻ ở dưới không bị nuốt (đỏ lúc máy tải cao / CI).
  await new Promise((r) => setTimeout(r, 50))
  move.mockClear()
  onOpenCard.mockClear()
  cardsByColumn[10] = [card(1, 10), card(2, 10)]
  cardsByColumn[20] = [card(3, 20), card(4, 20)]
})

describe("KanbanBoardView kéo thả", () => {
  it("thả giữa hai thẻ của cột khác ⇒ chuyển cột, chèn giữa đúng hai thẻ đó", async () => {
    render(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} />)
    await dragCard("Thẻ 1", { x: 400, y: 90 })
    expect(move).toHaveBeenCalledWith({ id: 1, payload: { column_id: 20, before_card_id: 3, after_card_id: 4 } })
  })

  it("đổi cột ⇒ toast Hoàn tác; bấm thì đưa card về đúng chỗ cũ (cột cũ, giữa hàng xóm cũ)", async () => {
    undoToasts.list = []
    render(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} />)
    await dragCard("Thẻ 1", { x: 400, y: 90 })
    await waitFor(() => expect(undoToasts.list).toHaveLength(1))
    expect(undoToasts.list[0].message).toContain("Thẻ 1")
    undoToasts.list[0].onUndo()
    // Thẻ 1 vốn đứng đầu cột 10, trước Thẻ 2.
    expect(move).toHaveBeenLastCalledWith({ id: 1, payload: { column_id: 10, before_card_id: undefined, after_card_id: 2 } })
  })

  it("thả cuối cột ⇒ nằm sau thẻ cuối", async () => {
    render(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} />)
    await dragCard("Thẻ 1", { x: 400, y: 700 })
    expect(move).toHaveBeenCalledWith({ id: 1, payload: { column_id: 20, before_card_id: 4, after_card_id: undefined } })
  })

  it("thả lại đúng chỗ cũ ⇒ không gọi máy chủ", async () => {
    render(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} />)
    await dragCard("Thẻ 1", { x: 40, y: 30 })
    expect(move).not.toHaveBeenCalled()
  })

  it("bấm thẻ ⇒ mở ngăn chi tiết; thẻ đang mở có viền chọn", () => {
    const { rerender } = render(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} selectedCardId={2} />)
    fireEvent.click(screen.getByText("Thẻ 1"))
    expect(onOpenCard).toHaveBeenCalledWith(1)
    expect(screen.getByText("Thẻ 2").closest("[data-selected]")).toBeTruthy()
    expect(screen.getByText("Thẻ 1").closest("[data-selected]")).toBeNull()
    rerender(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} selectedCardId={null} />)
  })

  it("nút «sang cột kế» chuyển thẻ xuống cuối cột kế + Hoàn tác về cột cũ; cột cuối không có nút", async () => {
    undoToasts.list = []
    render(<KanbanBoardView boardId={1} filters={{}} onOpenCard={onOpenCard} />)
    fireEvent.click(screen.getByRole("button", { name: /Chuyển “Thẻ 1” sang “Đang làm”/ }))
    expect(move).toHaveBeenCalledWith({ id: 1, payload: { column_id: 20 } })
    expect(onOpenCard).not.toHaveBeenCalled()
    await waitFor(() => expect(undoToasts.list).toHaveLength(1))
    undoToasts.list[0].onUndo()
    expect(move).toHaveBeenLastCalledWith({ id: 1, payload: { column_id: 10 } })
    expect(screen.queryByRole("button", { name: /Chuyển “Thẻ 3”/ })).toBeNull()
  })
})
