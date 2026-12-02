"use client"

import { useState, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { LoadingBlock } from "@/components/ui/loading-block"
import { ErrorState } from "@/components/ui/error-state"
import { cn } from "@/lib/utils"
import { FacebookBroadcasts } from "@/app/(dashboard)/settings/_components/integrations/facebook-broadcasts"
import { FacebookChatLinks } from "@/app/(dashboard)/settings/_components/integrations/facebook-chat-links"
import { FacebookComments } from "@/app/(dashboard)/settings/_components/integrations/facebook-comments"
import { FacebookFlows } from "@/app/(dashboard)/settings/_components/integrations/facebook-flows"
import { useFacebookStatus } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"
import { useContactSourceOptions } from "@/app/(dashboard)/settings/_components/integrations/use-webhooks"
import { apiErrorMessage } from "@/app/(dashboard)/settings/_components/integrations/webhook-types"
import { useSendZns } from "@/app/(dashboard)/settings/_components/integrations/zalo-oa/use-zalo-oa"
import { useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { NeedChannel } from "./need-channel"
import { useMarketingChannels, useMarketingSummary } from "./use-marketing"

const FB_CONNECT = "/connections?muc=facebook"
const ZALO_CONNECT = "/connections?muc=zalo-oa"
const num = (v: string | null) => Number(v) || undefined

/** Công cụ trên Page Facebook: chưa có Page nào đang dùng ⇒ thông báo nối kênh trước, dữ liệu cũ (luật, lượt gửi) vẫn hiện bên dưới. */
function FacebookTool({ what, children }: { what: string; children: (pages: ReturnType<typeof useMarketingChannels>["pages"]) => ReactNode }) {
  const ch = useMarketingChannels()
  if (ch.pagesLoading) return <LoadingBlock count={3} label="Đang tải Fanpage…" />
  return (
    <div className="space-y-4">
      {ch.pages.length === 0 && <NeedChannel channel="Fanpage Facebook" href={FB_CONNECT} what={what} />}
      {children(ch.pages)}
    </div>
  )
}

/** Tự động › Bình luận → nhắn riêng — mọi thứ thuộc Fanpage đang chọn ở thanh bên; `?luat=` chọn sẵn một luật (vd vừa tạo từ Thư viện mẫu; thuộc Fanpage khác ⇒ đổi Fanpage). */
export function CommentsPage() {
  const params = useSearchParams()
  const status = useFacebookStatus(true)
  const fp = useCurrentFanpage()
  return <FacebookTool what="tự động trả lời bình luận">{(pages) => <FacebookComments page={fp.current} pages={pages} enabled={!!status.data?.comment_automation} selected={num(params.get("luat"))} onSwitchPage={fp.setCurrent} />}</FacebookTool>
}

/** Tự động › Kịch bản nhắn tin; `?kich-ban=` chọn sẵn một kịch bản (thuộc Fanpage khác ⇒ đổi Fanpage đang làm việc). */
export function FlowsPage() {
  const params = useSearchParams()
  const fp = useCurrentFanpage()
  return <FacebookTool what="dựng kịch bản nhắn tin">{(pages) => <FacebookFlows page={fp.current} pages={pages} highlight={num(params.get("kich-ban"))} onSwitchPage={fp.setCurrent} />}</FacebookTool>
}

/** Tự động › Kịch bản › Link & QR mở chat (một cách bắt đầu kịch bản); `?link=` tô sáng một link. */
export function ChatLinksPage() {
  const params = useSearchParams()
  const sources = useContactSourceOptions(true)
  const fp = useCurrentFanpage()
  return <FacebookTool what="tạo link và mã QR mở chat">{() => <FacebookChatLinks page={fp.current} sources={sources.data ?? []} highlight={num(params.get("link"))} />}</FacebookTool>
}

/** Marketing › Chiến dịch › Gửi Messenger hàng loạt; `?luot=` tô sáng một lượt gửi. */
export function MessengerPage() {
  const params = useSearchParams()
  const sources = useContactSourceOptions(true)
  return <FacebookTool what="gửi tin Messenger hàng loạt">{(pages) => <FacebookBroadcasts pages={pages} sources={sources.data ?? []} highlight={num(params.get("luot"))} />}</FacebookTool>
}

/** Marketing › Chiến dịch › Gửi ZNS (mẫu đã được Zalo duyệt) — chuyển từ Kết nối › Zalo OA; mọi thành viên gửi được. */
export function ZnsPage() {
  const ch = useMarketingChannels()
  const send = useSendZns()
  const [phone, setPhone] = useState("")
  const [tpl, setTpl] = useState("")
  const [json, setJson] = useState('{"customer_name":"Khách"}')
  if (ch.zaloLoading) return <LoadingBlock count={3} label="Đang tải Zalo OA…" />
  if (!ch.zaloOn || !ch.zaloConnected) return <NeedChannel channel="Zalo OA" href={ZALO_CONNECT} what="gửi tin ZNS" />
  const submit = () => {
    let data: Record<string, string>
    try { data = JSON.parse(json) } catch { toast.error("Dữ liệu mẫu phải là JSON hợp lệ"); return }
    send.mutate({ phone, template_id: tpl, template_data: data }, {
      onSuccess: () => toast.success("Đã gửi ZNS"),
      onError: (e) => toast.error(apiErrorMessage(e, "Gửi ZNS thất bại")),
    })
  }
  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        {ch.zaloNeedsReauth && <p className="text-sm text-amber-700">Zalo OA cần kết nối lại, ZNS tạm thời không gửi được.</p>}
        <p className="text-sm text-ax-ink-2">Gửi tin ZNS bằng mẫu đã được Zalo duyệt tới số điện thoại của khách. Điền dữ liệu các tham số của mẫu dạng JSON.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input aria-label="Số điện thoại" placeholder="Số điện thoại (0912…)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Input aria-label="Mã mẫu ZNS" placeholder="Mã mẫu ZNS (template_id)" value={tpl} onChange={(e) => setTpl(e.target.value)} />
        </div>
        <Input aria-label="Dữ liệu mẫu (JSON)" className="font-mono" value={json} onChange={(e) => setJson(e.target.value)} />
        <Button variant="ax-primary" size="ax" disabled={!phone || !tpl || send.isPending} onClick={submit}>
          {send.isPending && <Loader2 className="size-4 animate-spin" />} Gửi ZNS
        </Button>
      </CardContent>
    </Card>
  )
}

export const CHANNEL_LABEL: Record<string, string> = { facebook: "Facebook", zalo_oa: "Zalo OA", other: "Nhập tay, webhook và nguồn khác" }

/** Marketing › Hiệu quả › Khách theo kênh & Page: khách mới tuần này / tháng này theo `source_channel` + Page (#694). */
export function CustomersBySourcePage() {
  const [period, setPeriod] = useState<"week" | "month">("week")
  const q = useMarketingSummary(period)
  const rows = q.data?.by_source ?? []
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <div className="space-y-4">
      <div className="inline-flex gap-1 rounded-[10px] bg-ax-sunken p-1 shadow-ax-inset" role="group" aria-label="Kỳ">
        {(["week", "month"] as const).map((p) => (
          <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}
            className={cn("h-9 cursor-pointer rounded-md px-3.5 text-sm font-medium text-ax-ink-2 max-sm:h-11", period === p && "bg-ax-surface font-semibold text-ax-ink shadow-ax-card")}>
            {p === "week" ? "Tuần này" : "Tháng này"}
          </button>
        ))}
      </div>
      {q.isLoading && <LoadingBlock count={4} label="Đang tải…" />}
      {q.isError && <ErrorState title="Không tải được số khách theo kênh" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.data && (
        <Card>
          <CardContent className="space-y-4 py-4">
            <p className="text-sm text-ax-ink-2">
              <b className="text-ax-ink">{q.data.new_contacts}</b> khách mới, trong đó <b className="text-ax-ink">{q.data.new_contacts_from_pages}</b> từ Fanpage.
            </p>
            {rows.length === 0 ? (
              <p className="text-sm text-ax-ink-2">Chưa có khách mới trong {period === "week" ? "tuần" : "tháng"} này.</p>
            ) : (
              <ul className="space-y-3" data-testid="by-source">
                {rows.map((r) => {
                  const label = r.channel === "facebook" ? `Facebook · ${r.name ?? "Page đã gỡ"}` : (CHANNEL_LABEL[r.channel] ?? r.channel)
                  return (
                    <li key={`${r.channel}-${r.page_id ?? ""}`} className="space-y-1">
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="truncate font-medium text-ax-ink">{label}</span>
                        <span className="tabular-nums text-ax-ink-2">{r.count}</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-ax-sunken">
                        <div className={cn("h-full rounded-full", r.channel === "facebook" ? "bg-ax-primary" : r.channel === "zalo_oa" ? "bg-sky-500" : "bg-ax-ink-3")} style={{ width: `${(r.count / max) * 100}%` }} />
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
