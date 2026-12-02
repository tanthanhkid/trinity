"use client"

import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** Một dòng trong khung giả lập: tin của Page (trái, nền xám) hoặc của khách (phải, nền nhấn). */
export type PhoneLine =
  | { kind: "page"; text: string; buttons?: readonly string[]; highlight?: boolean; id?: string }
  | { kind: "user"; text: string; highlight?: boolean; id?: string }
  | { kind: "cards"; cards: readonly { title: string; subtitle?: string }[]; id?: string }
  /** Ghi chú giữa luồng: «2 giờ sau…», «Khách không thấy bước này». */
  | { kind: "note"; text: string; id?: string }
  | { kind: "typing"; id?: string }

/**
 * Khung giả lập điện thoại (thiết kế 12/2026, `.ps`): khung trung tính, KHÔNG logo nền tảng, để chủ shop hình dung
 * khách nhận gì ở từng bước. Dùng chung cho Kịch bản, Bình luận → nhắn riêng, Phân khúc & gửi tin, Thư viện mẫu.
 * Chỉ hiển thị — không gửi gì.
 */
export function PhoneFrame({
  pageName,
  lines,
  title = "Messenger",
  footer,
  className,
  onButton,
}: {
  pageName: string
  lines: readonly PhoneLine[]
  title?: string
  footer?: ReactNode
  className?: string
  /** Bấm nút trả lời nhanh trong khung (chạy thử rẽ nhánh). */
  onButton?: (label: string, index: number) => void
}) {
  return (
    <figure className={cn("fb-phone", className)} aria-label={`Xem trước: khách thấy gì trên ${title}`}>
      <div className="fb-phone-head">
        <span className="fb-phone-av" aria-hidden>{pageName.slice(0, 1).toUpperCase()}</span>
        <span className="min-w-0">
          <b className="block truncate">{pageName}</b>
          <small>{title}</small>
        </span>
      </div>
      <div className="fb-phone-body" role="log" aria-live="polite">
        {lines.map((l, i) => {
          const key = l.id ?? String(i)
          if (l.kind === "note") return <p key={key} className="fb-phone-note">{l.text}</p>
          if (l.kind === "typing") return <p key={key} className="fb-phone-typing" aria-label="Đang soạn">•••</p>
          if (l.kind === "cards")
            return (
              <div key={key} className="fb-phone-cards" data-id={l.id}>
                {l.cards.map((c) => (
                  <div key={c.title} className="fb-phone-card">
                    <b>{c.title}</b>
                    {c.subtitle && <small>{c.subtitle}</small>}
                  </div>
                ))}
              </div>
            )
          return (
            <div key={key} className={cn("fb-phone-row", l.kind === "user" && "is-user")} data-id={l.id}>
              <p className={cn("fb-phone-msg", l.highlight && "is-hl")}>{l.text || " "}</p>
              {l.kind === "page" && l.buttons && l.buttons.length > 0 && (
                <div className="fb-phone-qr">
                  {l.buttons.map((b, bi) => (
                    <button key={`${bi}-${b}`} type="button" onClick={onButton ? () => onButton(b, bi) : undefined} disabled={!onButton} className="fb-phone-qr-btn">
                      {b}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {footer && <figcaption className="fb-phone-foot">{footer}</figcaption>}
    </figure>
  )
}
