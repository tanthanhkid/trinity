"use client"

/* =============================================================================
 * Mảnh trình bày của Hộp thư Facebook (`/inbox`, 12/2026) — CHỈ HIỂN THỊ, mọi số đều suy ra từ các dòng đã tải
 * (`/interactions`), không gọi API, không đổi luồng gửi tin. Dáng ở `styles/inbox-ui.css` (prefix `ibx-`).
 *   - dòng hội thoại: avatar chữ cái màu ổn định theo tên + huy hiệu kênh (Messenger / Bình luận), chưa đọc thì đậm + vạch
 *     trái, chip «chờ bao lâu» màu theo mức gấp, chấm cảnh báo có vòng lan khi sắp hết 24 giờ / chờ lâu
 *   - nhóm theo ngày «Hôm nay / Hôm qua / Cũ hơn», tab loại có số đếm, trạng thái trống có minh hoạ nhiều lớp
 * ========================================================================== */

import type { ReactNode } from "react"
import { Bot, Check, Clock, Inbox, Keyboard, MessageCircle, MessageSquareText, MousePointerClick, Timer } from "lucide-react"
import { shellInitials } from "@/components/app-shell/avatar"
import { todayVn, vnDateKey } from "@/lib/format"
import type { Interaction } from "@/lib/inbox-queries"
import "@/styles/inbox-ui.css"

/* ---------- suy luận thuần (test được, không phụ thuộc DOM) ---------- */

/** Tông avatar: ổn định theo tên (cùng khách luôn cùng màu), lấy từ bảng màu phân hệ có sẵn bản tối. */
const AVATAR_TONES = ["blue", "cyan", "teal", "emerald", "violet", "indigo", "amber", "rose", "orange", "sky", "fuchsia", "green"] as const
export function avatarTone(name: string): (typeof AVATAR_TONES)[number] {
  let h = 0
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return AVATAR_TONES[h % AVATAR_TONES.length]
}

/** Mức gấp theo thời gian khách chờ: dưới 30 phút · 30 phút–2 giờ · từ 2 giờ. */
export type Urgency = "fresh" | "warm" | "late"
const MIN = 60_000

/** «vừa xong» · «12 phút» · «3 giờ» · «2 ngày» — ngắn để vừa một chip. */
export function shortSpan(ms: number): string {
  const m = Math.floor(ms / MIN)
  if (m < 1) return "vừa xong"
  if (m < 60) return `${m} phút`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} giờ`
  return `${Math.floor(h / 24)} ngày`
}

/** Khách đang chờ bao lâu (chỉ dòng «chưa trả lời»): tin nhắn tính từ tin cuối của khách, bình luận từ lúc bình luận. */
export function waitInfo(r: Pick<Interaction, "status" | "type" | "at" | "last_inbound_at">, now: number): { ms: number; label: string; urgency: Urgency } | null {
  if (r.status !== "unanswered") return null
  const from = Date.parse((r.type === "message" && r.last_inbound_at) || r.at)
  if (Number.isNaN(from)) return null
  const ms = Math.max(0, now - from)
  const urgency: Urgency = ms < 30 * MIN ? "fresh" : ms < 120 * MIN ? "warm" : "late"
  return { ms, label: ms < MIN ? "Vừa nhắn" : `Chờ ${shortSpan(ms)}`, urgency }
}

export type DayGroup = "today" | "yesterday" | "older"
export const DAY_GROUP_LABEL: Record<DayGroup, string> = { today: "Hôm nay", yesterday: "Hôm qua", older: "Cũ hơn" }

export function dayGroupOf(iso: string, today = todayVn()): DayGroup {
  const key = vnDateKey(iso)
  if (!key || key === today) return key ? "today" : "older"
  const y = new Date(`${today}T00:00:00+07:00`)
  y.setDate(y.getDate() - 1)
  return key === vnDateKey(y) ? "yesterday" : "older"
}

/** Chia dòng theo nhóm ngày, giữ nguyên thứ tự máy chủ trả trong từng nhóm; bỏ nhóm rỗng. */
export function groupByDay<T extends { at: string }>(rows: readonly T[], today = todayVn()): { group: DayGroup; rows: T[] }[] {
  const b: Record<DayGroup, T[]> = { today: [], yesterday: [], older: [] }
  for (const r of rows) b[dayGroupOf(r.at, today)].push(r)
  return (["today", "yesterday", "older"] as const).filter((g) => b[g].length > 0).map((g) => ({ group: g, rows: b[g] }))
}

/* ---------- tab loại có số đếm ---------- */

/**
 * Tab Tất cả / Tin nhắn / Bình luận. Giữ đúng vai radiogroup «Loại» + chữ nhãn như `Segmented` cũ (test, trình đọc màn hình);
 * số đếm nằm ở `data-count` và vẽ bằng CSS (`::after`) để chữ của nút vẫn là đúng tên tab.
 */
export function IbxTypeTabs<T extends string>({ value, options, counts, onChange }: {
  value: T
  options: readonly { value: T; label: string }[]
  counts: Partial<Record<T, string>>
  onChange: (v: T) => void
}) {
  return (
    <div role="radiogroup" aria-label="Loại" className="ibx-tabs">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          data-count={counts[o.value] || undefined}
          data-kind={o.value || "all"}
          onClick={() => onChange(o.value)}
          className="ibx-tab"
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/* ---------- dòng hội thoại ---------- */

export function IbxAvatar({ name, kind }: { name: string; kind: "message" | "comment" }) {
  return (
    <span className="ibx-ava" data-tone={avatarTone(name)} aria-hidden>
      <span className="ibx-ava-txt">{shellInitials(name)}</span>
      <span className="ibx-ava-ch" data-kind={kind}>
        {kind === "message" ? <MessageCircle /> : <MessageSquareText />}
      </span>
    </span>
  )
}

export function IbxRow({ r, name, preview, time, active, now, signal, onClick }: {
  r: Interaction
  name: string
  preview: string
  time: string
  active: boolean
  now: number
  /** Nhắc sắp hết 24 giờ Messenger (`listSignal`) — chữ giữ nguyên như cũ. */
  signal: string | null
  onClick: () => void
}) {
  const unread = r.unread_count ?? 0
  const wait = waitInfo(r, now)
  const alarm = signal !== null || wait?.urgency === "late"
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active || undefined}
      className="ibx-row"
      data-unread={unread > 0 ? "" : undefined}
      data-kind={r.type}
      data-urgency={wait?.urgency}
    >
      <span className="ibx-row-ava">
        <IbxAvatar name={name} kind={r.type} />
        {alarm ? <span className="ibx-pulse" aria-hidden /> : null}
      </span>
      <span className="ibx-row-main">
        <span className="ibx-row-top">
          <span className="ibx-name">{name}</span>
          <span className="ibx-time">{time}</span>
        </span>
        <span className="ibx-row-mid">
          <span className="ibx-preview">{preview}</span>
          {unread > 0 ? <span className="ibx-unread" aria-label={`${unread} tin chưa đọc`}>{unread}</span> : null}
        </span>
        {wait || signal || r.status !== "unanswered" ? (
          <span className="ibx-row-meta">
            {wait ? (
              <span className="ibx-chip" data-tone={wait.urgency}><Clock aria-hidden />{wait.label}</span>
            ) : r.status === "auto" ? (
              <span className="ibx-chip" data-tone="auto"><Bot aria-hidden />Tự động đã trả lời</span>
            ) : (
              <span className="ibx-chip" data-tone="done"><Check aria-hidden />Đã trả lời</span>
            )}
            {signal ? <span className="ibx-signal"><span aria-hidden className="ibx-signal-dot" />{signal}</span> : null}
          </span>
        ) : null}
      </span>
    </button>
  )
}

export function IbxGroupHead({ group, count }: { group: DayGroup; count: number }) {
  return (
    <h3 className="ibx-group-head" data-group={group}>
      <span>{DAY_GROUP_LABEL[group]}</span>
      <span className="ibx-group-count">{count}</span>
    </h3>
  )
}

/** Hàng giả lúc tải (thay vòng quay): giữ đúng nhịp dòng thật để danh sách không nhảy khi dữ liệu về. */
export function IbxListSkeleton() {
  return (
    <div className="ibx-skel" role="status" aria-label="Đang tải">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="ibx-skel-row" aria-hidden>
          <span className="ibx-skel-ava" />
          <span className="ibx-skel-lines"><span /><span /></span>
        </div>
      ))}
    </div>
  )
}

/* ---------- minh hoạ + trạng thái trống ---------- */

/** Minh hoạ nhiều lớp: lưới mờ · hai vòng lan · ô icon có quầng · hai vệ tinh nhỏ (tin nhắn, bình luận). */
export function IbxArt({ icon, size = "md", tone = "primary" }: { icon?: ReactNode; size?: "md" | "lg"; tone?: "primary" | "muted" | "warn" }) {
  return (
    <span className="ibx-art" data-size={size} data-tone={tone} aria-hidden>
      <span className="ibx-art-grid" />
      <span className="ibx-art-ring" />
      <span className="ibx-art-ring" data-n="2" />
      <span className="ibx-art-core">{icon ?? <Inbox />}</span>
      <span className="ibx-art-sat" data-n="1"><MessageCircle /></span>
      <span className="ibx-art-sat" data-n="2"><MessageSquareText /></span>
    </span>
  )
}

/** Trạng thái trống trong cột danh sách: minh hoạ + tiêu đề + một câu hướng dẫn + (tuỳ) nút hành động sẵn có. */
export function IbxEmpty({ title, children, action, tone }: { title?: string; children: ReactNode; action?: ReactNode; tone?: "primary" | "muted" | "warn" }) {
  return (
    <div className="ibx-empty">
      <IbxArt tone={tone} />
      {title ? <p className="ibx-empty-title">{title}</p> : null}
      <p className="ibx-empty-text">{children}</p>
      {action ? <div className="ibx-empty-action">{action}</div> : null}
    </div>
  )
}

/** Số nhanh của các dòng đã tải — cho khung «Chưa mở hội thoại». */
export interface InboxPulse { waiting: number; unread: number; expiring: number; late: number; more: boolean }

export function inboxPulse(rows: readonly Interaction[], now: number, expiring: (r: Interaction) => boolean, more: boolean): InboxPulse {
  let waiting = 0, unread = 0, exp = 0, late = 0
  for (const r of rows) {
    if (r.status === "unanswered") waiting++
    if ((r.unread_count ?? 0) > 0) unread++
    if (expiring(r)) exp++
    if (waitInfo(r, now)?.urgency === "late") late++
  }
  return { waiting, unread, expiring: exp, late, more }
}

/**
 * Khung giữa khi chưa mở hội thoại: minh hoạ lớn, câu hướng dẫn, ba ô số (chờ trả lời / chưa đọc / sắp hết 24 giờ) suy ra
 * từ danh sách đang tải, nút mở hội thoại chờ lâu nhất (nếu có) và mẹo dùng.
 */
export function IbxIdle({ pulse, onOpenOldest }: { pulse: InboxPulse | null; onOpenOldest?: () => void }) {
  const plus = pulse?.more ? "+" : ""
  return (
    <div className="ibx-idle">
      <div className="ibx-idle-inner">
        <IbxArt size="lg" />
        <p className="ibx-idle-title">Chưa mở hội thoại</p>
        <p className="ibx-idle-text">Chọn một hội thoại bên trái để xem tin và trả lời khách.</p>
        {pulse ? (
          <div className="ibx-stats">
            <div className="ibx-stat" data-tone="primary" data-empty={pulse.waiting === 0 ? "" : undefined}>
              <span className="ibx-stat-ico"><Timer aria-hidden /></span>
              <span className="ibx-stat-num">{pulse.waiting}{pulse.waiting ? plus : ""}</span>
              <span className="ibx-stat-label">Đang chờ trả lời</span>
            </div>
            <div className="ibx-stat" data-tone="cyan" data-empty={pulse.unread === 0 ? "" : undefined}>
              <span className="ibx-stat-ico"><MessageCircle aria-hidden /></span>
              <span className="ibx-stat-num">{pulse.unread}{pulse.unread ? plus : ""}</span>
              <span className="ibx-stat-label">Hội thoại có tin mới</span>
            </div>
            <div className="ibx-stat" data-tone="warn" data-empty={pulse.expiring + pulse.late === 0 ? "" : undefined}>
              <span className="ibx-stat-ico"><Clock aria-hidden /></span>
              <span className="ibx-stat-num">{pulse.expiring + pulse.late}{pulse.expiring + pulse.late ? plus : ""}</span>
              <span className="ibx-stat-label">Cần trả lời gấp</span>
            </div>
          </div>
        ) : null}
        {onOpenOldest ? (
          <button type="button" className="ibx-cta" onClick={onOpenOldest}>
            <MousePointerClick aria-hidden />Mở khách chờ lâu nhất
          </button>
        ) : null}
        <ul className="ibx-tips">
          <li><Keyboard aria-hidden /><span><kbd>Enter</kbd> gửi · <kbd>Shift</kbd>+<kbd>Enter</kbd> xuống dòng khi soạn trả lời.</span></li>
          <li><Clock aria-hidden /><span>Messenger cho nhắn tự do 24 giờ kể từ tin cuối của khách — chấm cam nhấp nháy là sắp hết hạn hoặc khách đã chờ lâu.</span></li>
          <li><Timer aria-hidden /><span>Bật «Chưa trả lời» để chỉ còn những khách đang đợi mình.</span></li>
        </ul>
      </div>
    </div>
  )
}

/** Cột hồ sơ khi chưa chọn hội thoại. */
export function IbxSideIdle() {
  return (
    <div className="ibx-side-idle">
      <IbxArt tone="muted" />
      <p className="ibx-empty-title">Khách hàng</p>
      <p className="ibx-empty-text">Chọn một hội thoại để xem thông tin khách.</p>
    </div>
  )
}
