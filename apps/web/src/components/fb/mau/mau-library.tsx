"use client"

import { useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { ArrowLeft, CalendarDays, Hand, LayoutGrid, Loader2, PartyPopper, Phone, Search, ShoppingBag, Tag, type LucideIcon } from "lucide-react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { PhoneFrame } from "@/components/fb/phone-frame"
import { Segmented } from "@/components/fb/segmented"
import { useCurrentFanpage } from "@/hooks/use-current-fanpage"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { usePermissions } from "@/lib/rbac"
import { mauPreview } from "./mau-build"
import { LOAI_MAU, MAU, MUC_MAU, NGANH, fill, mauValues, timMau, type LoaiMau, type Mau, type MauValues, type MucMau, type Nganh } from "./mau-data"
import { useApplyMau } from "./mau-apply"
import { LOAI_ICON, MAU_ROUTE, MauGrid, PageLockNote, pageUsable } from "./mau-ui"

const NGANH_OPTS = (Object.keys(NGANH) as Nganh[]).map((k) => ({ value: k, label: NGANH[k] }))
const isLoai = (x: string | null): x is LoaiMau => x === "bl" || x === "kb" || x === "ld"

/** Mẫu lịch đăng chỉ hiện khi công ty bật đăng bài và người dùng được đăng bài. */
function useVisibleMau() {
  const { features } = useOrgFeatures()
  const { can } = usePermissions()
  const posting = features.social_posting !== false && can("social.post")
  return useMemo(() => MAU.filter((m) => m.loai !== "ld" || posting), [posting])
}

function MauPreview({ m, back }: { m: Mau; back: string }) {
  const { current } = useCurrentFanpage()
  const shop = current?.name ?? "Fanpage của bạn"
  const [nganh, setNganh] = useState<Nganh>("banh")
  const [edits, setEdits] = useState<MauValues>({})
  const v = mauValues(m, nganh, shop, edits)
  const [now] = useState(() => new Date())
  const pv = mauPreview(m, v, now)
  const { apply, pending } = useApplyMau()
  const Icon = LOAI_ICON[m.loai]
  const needPage = m.loai !== "ld" && !pageUsable(current)
  return (
    <div className="space-y-4" data-testid="mau-preview">
      <Link href={back} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-ax-ink-2 hover:text-ax-ink">
        <ArrowLeft className="size-4" aria-hidden />Thư viện mẫu
      </Link>
      <div className="space-y-1.5">
        <span className="inline-flex items-center gap-1 rounded-full border border-ax-line px-2 py-0.5 text-xs font-medium text-ax-ink-2">
          <Icon className="size-3.5" aria-hidden />{LOAI_MAU[m.loai].label}
        </span>
        <h2 className="text-[20px] font-semibold text-ax-ink">{m.ten}</h2>
        <p className="text-sm text-ax-ink-2">{m.cau}</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        <PhoneFrame pageName={shop} title={pv.title} lines={pv.lines} footer={m.note ?? "Chỉ xem thử — không gửi cho ai"} />
        <section aria-labelledby="dien-t" className="space-y-4 self-start rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-4 shadow-ax-card">
          <div className="flex items-baseline justify-between gap-2">
            <h3 id="dien-t" className="text-[16px] font-semibold text-ax-ink">Điền vài chỗ</h3>
            <span className="text-xs text-ax-ink-2">~{m.phut} phút</span>
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-ax-ink">Gợi ý sẵn cho</p>
            <Segmented label="Gợi ý sẵn cho" value={nganh} options={NGANH_OPTS} onChange={(n) => { setNganh(n); setEdits({}) }} />
          </div>
          {m.fields.map((f) => {
            const id = `mau-${f.key}`
            const value = edits[f.key] ?? fill(m.vd[nganh][f.key] ?? "", { shop })
            const set = (x: string) => setEdits((e) => ({ ...e, [f.key]: x }))
            return (
              <div key={f.key} className="flex flex-col gap-1.5">
                <Label htmlFor={id}>{f.label}</Label>
                {f.multiline ? <Textarea id={id} rows={3} value={value} maxLength={1000} onChange={(e) => set(e.target.value)} /> : <Input id={id} value={value} maxLength={300} onChange={(e) => set(e.target.value)} className="max-sm:h-11" />}
                {f.list && <span className="text-xs text-ax-ink-2">Cách nhau bằng dấu phẩy</span>}
              </div>
            )
          })}
          <p className="text-xs text-ax-ink-2">Viết <code>{"{ten}"}</code> để gọi tên khách.</p>
          {needPage && <PageLockNote page={current} what="dùng mẫu này" />}
          <div className="flex flex-wrap items-center gap-3 border-t border-ax-divider pt-4">
            <Button variant="ax-primary" size="ax" disabled={pending || needPage} onClick={() => void apply(m, v, current)} className="max-sm:h-11 max-sm:w-full">
              {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}Dùng mẫu này
            </Button>
            <p className="min-w-0 flex-1 text-xs text-ax-ink-2">
              {needPage
                ? null
                : m.loai === "ld"
                  ? "Tạo 3 bài nháp — bài chỉ lên Fanpage khi bạn duyệt."
                  : m.loai === "bl"
                    ? `Tạo luật cho ${shop} ở chế độ Chạy thử: Trinity ghi lại sẽ làm gì, chưa gửi cho khách thật.`
                    : `Tạo kịch bản cho ${shop} ở trạng thái Tắt: chạy thử trên khung điện thoại rồi bật khi thấy ổn.`}
            </p>
          </div>
        </section>
      </div>
    </div>
  )
}

/** Mục tiêu: icon + tông màu + một câu lợi ích — để người dùng chọn theo VIỆC MUỐN LÀM, không phải theo tên kỹ thuật. */
const MUC_META: Record<MucMau, { icon: LucideIcon; tone: string; desc: string }> = {
  gia: { icon: Tag, tone: "blue", desc: "Khách hỏi giá là có câu trả lời ngay" },
  chot: { icon: ShoppingBag, tone: "emerald", desc: "Dẫn khách từ hỏi tới đặt hàng" },
  minigame: { icon: PartyPopper, tone: "fuchsia", desc: "Kéo bình luận, tăng tương tác bài" },
  chao: { icon: Hand, tone: "cyan", desc: "Tin đầu tiên của khách luôn được đáp" },
  sdt: { icon: Phone, tone: "orange", desc: "Gom số điện thoại để chăm sóc sau" },
  lich: { icon: CalendarDays, tone: "violet", desc: "Fanpage có bài đều mỗi tuần" },
}

/** Bỏ dấu + chữ thường để gõ «hoi gia» vẫn ra «Hỏi giá». */
const norm = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase()
const byPho = (a: Mau, b: Mau) => Number(!!b.pho) - Number(!!a.pho)

/** Tự động › Thư viện mẫu. `?loai=bl|kb|ld` chỉ hiện mẫu loại đó; `?mau=<id>` mở xem trước một mẫu.
 *  Chọn nhanh theo 3 lớp: loại (thanh trên) → mục tiêu (ô lớn có icon + lợi ích) → ô tìm; khi chưa lọc thì xếp nhóm theo mục tiêu. */
export function MauLibrary() {
  const params = useSearchParams()
  const rawLoai = params.get("loai")
  const loai = isLoai(rawLoai) ? rawLoai : null
  const visible = useVisibleMau()
  const open = timMau(params.get("mau"))
  const [muc, setMuc] = useState<string>("")
  const [q, setQ] = useState("")
  const back = loai ? `${MAU_ROUTE}?loai=${loai}` : MAU_ROUTE
  if (open && visible.includes(open)) return <MauPreview key={open.id} m={open} back={back} />
  const ofLoai = visible.filter((m) => !loai || m.loai === loai)
  const goals = MUC_MAU.filter((x) => ofLoai.some((m) => m.muc === x.key))
  const nq = norm(q.trim())
  const list = ofLoai.filter((m) => (!muc || m.muc === muc) && (!nq || norm(`${m.ten} ${m.cau} ${LOAI_MAU[m.loai].label}`).includes(nq))).sort(byPho)
  const grouped = !muc && !nq
  const loaiTabs = [
    { key: null, label: "Mọi loại", n: visible.length },
    ...(Object.keys(LOAI_MAU) as LoaiMau[]).map((k) => ({ key: k, label: LOAI_MAU[k].label, n: visible.filter((m) => m.loai === k).length })),
  ].filter((t) => t.n > 0)
  const mucLabel = MUC_MAU.find((x) => x.key === muc)?.label
  return (
    <div className="mau-lib space-y-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-sm text-ax-ink-2">Chọn mẫu dựng sẵn, sửa vài chữ là chạy. Mẫu mới luôn bắt đầu ở chế độ thử — chưa gửi cho khách thật.</p>
        <label className="mau-search relative w-full lg:w-80">
          <span className="sr-only">Tìm mẫu</span>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ax-ink-3" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm: hỏi giá, minigame, số điện thoại…" className="h-11 rounded-xl pl-10" data-show-placeholder />
        </label>
      </div>

      <nav aria-label="Loại mẫu" className="mau-tabs -mx-4 flex gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        {loaiTabs.map((t) => {
          const Icon = t.key ? LOAI_ICON[t.key] : LayoutGrid
          const on = loai === t.key
          return (
            <Link key={t.key ?? "all"} href={t.key ? `${MAU_ROUTE}?loai=${t.key}` : MAU_ROUTE} aria-current={on ? "page" : undefined} data-on={on ? "" : undefined} className="mau-tab">
              <Icon className="size-4" aria-hidden />{t.label}<span className="mau-tab-n">{t.n}</span>
            </Link>
          )
        })}
      </nav>

      <section aria-labelledby="muc-t" className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="muc-t" className="text-[15px] font-semibold text-ax-ink">Bạn muốn làm gì?</h2>
          {muc && <button type="button" onClick={() => setMuc("")} className="min-h-11 text-sm font-medium text-ax-primary-ink hover:underline sm:min-h-0">Bỏ chọn · xem tất cả</button>}
        </div>
        <div role="group" aria-label="Lọc theo mục tiêu" className="grid grid-cols-2 gap-2.5 md:grid-cols-3">
          {goals.map((g) => {
            const meta = MUC_META[g.key]
            const n = ofLoai.filter((m) => m.muc === g.key).length
            return (
              <button key={g.key} type="button" aria-pressed={muc === g.key} aria-label={g.label} onClick={() => setMuc(muc === g.key ? "" : g.key)}
                className="mau-goal" data-tone={meta.tone}>
                <span className="mau-goal-ico" aria-hidden><meta.icon className="size-5" /></span>
                <span className="min-w-0 text-left">
                  <span className="block font-semibold leading-snug text-ax-ink">{g.label}</span>
                  <span className="mt-0.5 block text-xs text-ax-ink-2 max-sm:hidden">{meta.desc}</span>
                </span>
                <span className="mau-goal-n" aria-hidden>{n}</span>
              </button>
            )
          })}
        </div>
      </section>

      {list.length === 0 ? (
        <div className="rounded-[var(--ax-radius-card)] border border-dashed border-ax-line px-4 py-10 text-center">
          <p className="font-semibold text-ax-ink">Chưa có mẫu khớp «{q.trim()}»</p>
          <p className="mt-1 text-sm text-ax-ink-2">Thử từ khác, hoặc chọn một mục tiêu ở trên.</p>
          <Button variant="ax-secondary" size="ax-sm" className="mt-3 max-sm:min-h-11" onClick={() => { setQ(""); setMuc("") }}>Xoá tìm kiếm</Button>
        </div>
      ) : grouped ? (
        goals.map((g) => {
          const meta = MUC_META[g.key]
          const items = list.filter((m) => m.muc === g.key)
          return (
            <section key={g.key} aria-labelledby={`nhom-${g.key}`} className="space-y-3">
              <h3 id={`nhom-${g.key}`} className="mau-group-h" data-tone={meta.tone}>
                <span className="mau-goal-ico" aria-hidden><meta.icon className="size-4" /></span>
                {g.label}<span className="font-normal text-ax-ink-3">· {items.length} mẫu</span>
              </h3>
              <MauGrid list={items} />
            </section>
          )
        })
      ) : (
        <section aria-live="polite" className="space-y-3">
          <h3 className="text-sm font-medium text-ax-ink-2">
            {list.length} mẫu{mucLabel ? ` cho «${mucLabel}»` : ""}{nq ? ` khớp «${q.trim()}»` : ""}
          </h3>
          <MauGrid list={list} />
        </section>
      )}
    </div>
  )
}
