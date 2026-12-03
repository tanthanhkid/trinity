import type { CommentRuleInput, FlowStep, FlowTrigger } from "@/app/(dashboard)/settings/_components/integrations/use-facebook"

/**
 * Thư viện mẫu (Tự động): một nguồn dữ liệu cho lưới mẫu, trạng thái trống và nút «Từ thư viện mẫu». Mỗi mẫu CHỈ dùng
 * loại luật / bước máy chủ đã hỗ trợ:
 *  - Bình luận: từ khoá, câu trả lời công khai, MỘT tin nhắn riêng (chỉ chữ), ẩn bình luận có SĐT, mỗi người một lần.
 *  - Kịch bản: bắt đầu bằng từ khoá hoặc tin đầu tiên; bước gửi tin, nút cho khách chọn (≤10 nút, ≤20 ký tự), hỏi và lưu
 *    SĐT / email / ghi chú, chờ ≤23 giờ; chỉ gửi trong 24 giờ kể từ tin cuối của khách.
 *  - Lịch đăng: tạo BÀI NHÁP — không bao giờ tự đăng; bài chỉ lên Fanpage khi người dùng duyệt.
 * `{ten}` trong chữ là tên khách (máy chủ tự thay); các ô khác (`{gia}`, `{shop}`…) thay ngay khi tạo.
 */
export type LoaiMau = "bl" | "kb" | "ld"
export type Nganh = "banh" | "tt" | "spa"
export type MauValues = Record<string, string>

export const LOAI_MAU: Record<LoaiMau, { label: string; href: string }> = {
  bl: { label: "Bình luận", href: "/marketing/tu-dong/binh-luan" },
  kb: { label: "Kịch bản nhắn tin", href: "/marketing/tu-dong/kich-ban" },
  ld: { label: "Lịch đăng", href: "/marketing/noi-dung/nhap" },
}

export const MUC_MAU = [
  { key: "gia", label: "Trả lời hỏi giá" },
  { key: "chot", label: "Chốt đơn qua inbox" },
  { key: "minigame", label: "Minigame tăng tương tác" },
  { key: "chao", label: "Chào khách mới nhắn tin" },
  { key: "sdt", label: "Thu số điện thoại" },
  { key: "lich", label: "Lịch đăng bài đều tay" },
] as const
export type MucMau = (typeof MUC_MAU)[number]["key"]

export const NGANH: Record<Nganh, string> = { banh: "Tiệm bánh", tt: "Thời trang", spa: "Spa" }

export interface MauField {
  key: string
  label: string
  multiline?: boolean
  /** Danh sách cách nhau bằng dấu phẩy. */
  list?: boolean
}

interface MauBase {
  id: string
  loai: LoaiMau
  muc: MucMau
  pho?: boolean
  phut: number
  ten: string
  cau: string
  fields: readonly MauField[]
  vd: Record<Nganh, MauValues>
  /** Ghi chú giới hạn hiện dưới khung xem trước. */
  note?: string
}

/** Bình luận: câu bình luận mẫu dưới bài + phần luật. */
export interface MauBinhLuan extends MauBase {
  loai: "bl"
  sample: { caption: string; comment: string }
  rule: (v: MauValues) => Omit<CommentRuleInput, "page_id" | "post_id" | "mode" | "is_active">
}
export interface MauKichBan extends MauBase {
  loai: "kb"
  flow: (v: MauValues) => { name: string; trigger: Exclude<FlowTrigger, "chat_link">; keywords: string[]; steps: FlowStep[] }
}
export interface MauLichDang extends MauBase {
  loai: "ld"
  /** Bài nháp: ngày (số ngày kể từ hôm nay) + giờ + nội dung. */
  posts: (v: MauValues) => Array<{ inDays: number; time: string; title: string; content: string }>
}
export type Mau = MauBinhLuan | MauKichBan | MauLichDang

/** Thay `{khoá}` bằng giá trị (giữ nguyên `{ten}` cho máy chủ). Hai lượt để giá trị chứa `{shop}` cũng được thay. */
export function fill(text: string, v: MauValues): string {
  let s = text
  for (let i = 0; i < 2; i++) s = s.replace(/\{(\w+)\}/g, (all, k: string) => (k === "ten" ? all : (v[k] ?? all)))
  return s
}
export const splitList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)

export const MAU: readonly Mau[] = [
  {
    id: "gia-bl", loai: "bl", muc: "gia", pho: true, phut: 1,
    ten: "Hỏi giá dưới bài → nhắn riêng bảng giá",
    cau: "Khách bình luận «giá» → Fanpage trả lời công khai và nhắn riêng bảng giá.",
    fields: [{ key: "tu", label: "Bình luận có từ", list: true }, { key: "gia", label: "Bảng giá gửi khách", multiline: true }],
    vd: {
      banh: { tu: "giá, bao nhiêu, ib", gia: "bánh khúc cây size 16 – 280.000 ₫, size 20 – 380.000 ₫" },
      tt: { tu: "giá, size, ib", gia: "đầm len cổ lọ 390.000 ₫, đủ size S–XL" },
      spa: { tu: "giá, bao nhiêu, ib", gia: "gội dưỡng sinh 120.000 ₫, chăm sóc da 350.000 ₫" },
    },
    sample: { caption: "Mẫu mới đã về, đặt trong ngày.", comment: "giá sao shop" },
    rule: (v) => ({
      name: "Hỏi giá → nhắn riêng bảng giá",
      keywords: splitList(v.tu),
      exclude_keywords: [],
      public_replies: ["Shop đã nhắn giá cho {ten} rồi nha", "Dạ {ten} xem tin nhắn giúp shop nhé"],
      private_reply: fill("Chào {ten}, {gia}. Trả lời tin này để đặt nhé!", v),
      hide_if_phone: true,
      once_per_user: true,
    }),
  },
  {
    id: "chot-bl", loai: "bl", muc: "chot", phut: 1,
    ten: "Bình luận «chốt» → nhắn xin địa chỉ",
    cau: "Khách bình luận «chốt» → Fanpage nhắn riêng xin địa chỉ và SĐT để lên đơn.",
    fields: [{ key: "tu", label: "Bình luận có từ", list: true }, { key: "them", label: "Báo thêm cho khách" }],
    vd: {
      banh: { tu: "chốt, lấy, đặt", them: "Phí giao 20.000 ₫ nội thành" },
      tt: { tu: "chốt, lấy", them: "Phí giao 30.000 ₫, miễn phí từ 2 món" },
      spa: { tu: "chốt, đặt, giữ chỗ", them: "Giữ giá ưu đãi tới hết 31/12" },
    },
    sample: { caption: "Hôm nay chỉ còn 30 suất.", comment: "chốt 2 hộp" },
    rule: (v) => ({
      name: "Bình luận chốt → xin địa chỉ",
      keywords: splitList(v.tu),
      exclude_keywords: [],
      public_replies: ["Shop nhắn {ten} xác nhận rồi nha"],
      private_reply: fill("{ten} ơi, shop nhận đơn của mình rồi nè. {them}. Cho shop xin địa chỉ và SĐT nha", v),
      hide_if_phone: true,
      once_per_user: true,
    }),
  },
  {
    id: "mg-bl", loai: "bl", muc: "minigame", pho: true, phut: 1,
    ten: "Minigame: bình luận «tham gia» → ghi nhận",
    cau: "Khách bình luận «tham gia» dưới bài minigame → Fanpage trả lời công khai và nhắn riêng xác nhận đã ghi nhận.",
    fields: [{ key: "qua", label: "Quà" }, { key: "ngay", label: "Ngày công bố" }],
    vd: {
      banh: { qua: "1 bánh kem 16 cm", ngay: "20/12" },
      tt: { qua: "voucher 200.000 ₫", ngay: "15/12" },
      spa: { qua: "1 buổi chăm sóc da", ngay: "18/12" },
    },
    note: "Nên gắn luật vào đúng bài minigame sau khi tạo (ô «Bài đăng»).",
    sample: { caption: "MINIGAME: bình luận «tham gia» để nhận {qua}. Công bố {ngay}.", comment: "tham gia nha shop" },
    rule: (v) => ({
      name: "Minigame — ghi nhận người tham gia",
      keywords: ["tham gia", "tham gia nha", "chơi"],
      exclude_keywords: [],
      public_replies: ["Đã ghi nhận {ten} nha, xem tin nhắn giúp shop"],
      private_reply: fill("Shop đã ghi nhận {ten} tham gia minigame nhận {qua}. Kết quả công bố {ngay} trên Fanpage nha!", v),
      hide_if_phone: false,
      once_per_user: true,
    }),
  },
  {
    id: "tv-bl", loai: "bl", muc: "sdt", phut: 1,
    ten: "Bình luận xin tư vấn → nhắn riêng xin SĐT",
    cau: "Khách bình luận «tư vấn» → Fanpage nhắn riêng xin SĐT; bình luận có số thì tự ẩn và lưu số vào khách hàng.",
    fields: [{ key: "tu", label: "Bình luận có từ", list: true }, { key: "loi", label: "Tin nhắn riêng", multiline: true }],
    vd: {
      banh: { tu: "tư vấn, ib, inbox", loi: "Chào {ten}! Cho {shop} xin SĐT để tư vấn mẫu bánh hợp dịp của mình nha" },
      tt: { tu: "tư vấn, ib, size", loi: "Chào {ten}! Cho {shop} xin SĐT và chiều cao, cân nặng để tư vấn size nha" },
      spa: { tu: "tư vấn, ib, inbox", loi: "Chào {ten}! Cho {shop} xin SĐT để chuyên viên gọi tư vấn liệu trình nha" },
    },
    sample: { caption: "Còn vài suất ưu đãi tháng này.", comment: "tư vấn giúp em" },
    rule: (v) => ({
      name: "Xin tư vấn → xin SĐT",
      keywords: splitList(v.tu),
      exclude_keywords: [],
      public_replies: ["Shop nhắn riêng {ten} rồi nha"],
      private_reply: fill(v.loi, v),
      hide_if_phone: true,
      once_per_user: true,
    }),
  },
  {
    id: "gia-ib", loai: "kb", muc: "gia", phut: 1,
    ten: "Khách nhắn hỏi giá → gửi bảng giá",
    cau: "Khách nhắn «giá», «bảng giá» → Fanpage gửi bảng giá kèm nút đặt.",
    fields: [{ key: "tu", label: "Tin nhắn có từ", list: true }, { key: "gia", label: "Bảng giá", multiline: true }, { key: "nut", label: "Chữ trên nút đặt" }],
    vd: {
      banh: { tu: "giá, bảng giá, menu", gia: "bánh kem 16 cm từ 250.000 ₫, 20 cm từ 350.000 ₫", nut: "Đặt bánh" },
      tt: { tu: "giá, bảng giá", gia: "áo len 250.000 ₫, đầm 390.000 ₫, quần jean 320.000 ₫", nut: "Đặt hàng" },
      spa: { tu: "giá, bảng giá, dịch vụ", gia: "gội dưỡng sinh 120.000 ₫, chăm sóc da 350.000 ₫, nail 150.000 ₫", nut: "Đặt lịch" },
    },
    flow: (v) => ({
      name: "Hỏi giá → bảng giá",
      trigger: "keyword",
      keywords: splitList(v.tu),
      steps: [
        { id: "s1", text: fill("Dạ {shop} gửi {ten} bảng giá: {gia}", v), buttons: [{ title: v.nut.slice(0, 20) || "Đặt", next: "s2" }, { title: "Gặp nhân viên", next: "s3" }] },
        { id: "s2", text: "Cho shop xin SĐT để xác nhận đơn nha", ask: "phone", next: "s4" },
        { id: "s3", text: "Dạ nhân viên trả lời {ten} ngay đây ạ", next: null },
        { id: "s4", text: "Cảm ơn {ten}! Nhân viên sẽ gọi xác nhận trong ít phút", next: null },
      ],
    }),
  },
  {
    id: "chot-ib", loai: "kb", muc: "chot", pho: true, phut: 2,
    ten: "Đặt hàng qua inbox từng bước",
    cau: "Khách nhắn «đặt hàng» → Fanpage cho chọn món, hỏi ngày nhận, xin SĐT rồi để nhân viên chốt.",
    fields: [{ key: "mon", label: "Các lựa chọn cho khách bấm", list: true }, { key: "ngay", label: "Câu hỏi ngày nhận" }],
    vd: {
      banh: { mon: "Bánh sinh nhật, Bánh khúc cây, Đặt số lượng lớn", ngay: "{ten} cần nhận bánh ngày nào ạ?" },
      tt: { mon: "Đầm, Áo len, Quần jean", ngay: "{ten} muốn nhận hàng ngày nào nè?" },
      spa: { mon: "Gội dưỡng sinh, Chăm sóc da, Nail", ngay: "{ten} muốn hẹn ngày nào ạ?" },
    },
    flow: (v) => ({
      name: "Đặt hàng qua inbox",
      trigger: "keyword",
      keywords: ["đặt hàng", "đặt bánh", "mua", "order"],
      steps: [
        { id: "s1", text: "Dạ {ten} chọn giúp shop nha", buttons: splitList(v.mon).slice(0, 10).map((m) => ({ title: m.slice(0, 20), next: "s2" })) },
        { id: "s2", text: fill(v.ngay, v), ask: "note" },
        { id: "s3", text: "Cho shop xin SĐT để xác nhận đơn nha", ask: "phone" },
        { id: "s4", text: "Cảm ơn {ten}! Nhân viên sẽ nhắn chốt đơn ngay", next: null },
      ],
    }),
  },
  {
    id: "con-hang", loai: "kb", muc: "chot", phut: 1,
    ten: "Khách hỏi «còn không» → giữ hàng",
    cau: "Khách nhắn «còn không», «còn size» → Fanpage hỏi mẫu, size cần giữ và lưu vào ghi chú cho nhân viên.",
    fields: [{ key: "tu", label: "Tin nhắn có từ", list: true }, { key: "hoi", label: "Câu hỏi lại khách" }],
    vd: {
      banh: { tu: "còn không, còn bánh, còn hàng", hoi: "Dạ còn ạ! {ten} cần mẫu nào, size bao nhiêu để shop giữ cho mình?" },
      tt: { tu: "còn không, còn size, còn hàng", hoi: "Dạ còn ạ! {ten} cần màu nào, size gì để shop giữ cho mình?" },
      spa: { tu: "còn lịch, còn chỗ, còn trống", hoi: "Dạ còn ạ! {ten} muốn hẹn dịch vụ nào, khung giờ nào?" },
    },
    flow: (v) => ({
      name: "Hỏi còn hàng → giữ hàng",
      trigger: "keyword",
      keywords: splitList(v.tu),
      steps: [
        { id: "s1", text: fill(v.hoi, v), ask: "note" },
        { id: "s2", text: "Shop ghi lại rồi nha, nhân viên báo {ten} ngay", next: null },
      ],
    }),
  },
  {
    id: "chao", loai: "kb", muc: "chao", pho: true, phut: 1,
    ten: "Chào khách mới nhắn tin",
    cau: "Khách nhắn Fanpage lần đầu → Fanpage chào và đưa vài nút chọn nhanh.",
    fields: [{ key: "chao", label: "Lời chào", multiline: true }, { key: "nut", label: "Các nút chọn nhanh", list: true }],
    vd: {
      banh: { chao: "Chào {ten}! {shop} đây ạ, chị cần shop hỗ trợ gì nè?", nut: "Xem menu, Đặt bánh, Gặp nhân viên" },
      tt: { chao: "Chào {ten}! {shop} đây, hôm nay bạn tìm gì nè?", nut: "Hàng mới về, Bảng size, Gặp nhân viên" },
      spa: { chao: "Chào {ten}! {shop} xin chào, chị muốn tìm hiểu dịch vụ nào ạ?", nut: "Bảng giá, Đặt lịch, Gặp tư vấn" },
    },
    flow: (v) => ({
      name: "Chào khách mới",
      trigger: "first_message",
      keywords: [],
      steps: [
        { id: "s1", text: fill(v.chao, v), buttons: splitList(v.nut).slice(0, 10).map((m) => ({ title: m.slice(0, 20), next: "s2" })) },
        { id: "s2", text: "Dạ shop nhận rồi, nhân viên trả lời {ten} ngay nha", next: null },
      ],
    }),
  },
  {
    id: "sdt", loai: "kb", muc: "sdt", phut: 1,
    ten: "Để lại SĐT nhận ưu đãi",
    cau: "Khách nhắn «ưu đãi» → Fanpage xin SĐT, lưu vào hồ sơ khách rồi gửi mã giảm giá.",
    fields: [{ key: "ud", label: "Ưu đãi" }, { key: "ma", label: "Mã giảm giá" }, { key: "han", label: "Dùng tới ngày" }],
    vd: {
      banh: { ud: "giảm 10% đơn đầu", ma: "GIAM10", han: "31/12" },
      tt: { ud: "giảm 15% đơn đầu", ma: "MOI15", han: "15/01" },
      spa: { ud: "1 buổi gội dưỡng sinh miễn phí", ma: "GOIFREE", han: "31/12" },
    },
    flow: (v) => ({
      name: "SĐT nhận ưu đãi",
      trigger: "keyword",
      keywords: ["ưu đãi", "khuyến mãi", "giảm giá"],
      steps: [
        { id: "s1", text: fill("{shop} tặng {ten} {ud}. Để lại SĐT để shop gửi mã nha", v), ask: "phone" },
        { id: "s2", text: fill("Mã của {ten}: {ma}, dùng tới {han}", v), next: null },
      ],
    }),
  },
  {
    id: "lich-deu", loai: "ld", muc: "lich", pho: true, phut: 1,
    ten: "3 bài nháp cho tuần này",
    cau: "Có sẵn 3 bài nháp cách nhau 2 ngày, đúng khung giờ; bài chỉ lên Fanpage khi bạn duyệt.",
    fields: [{ key: "gio", label: "Giờ đăng" }, { key: "c1", label: "Bài 1" }, { key: "c2", label: "Bài 2" }, { key: "c3", label: "Bài 3" }],
    vd: {
      banh: { gio: "19:30", c1: "Mẫu bánh mới tuần này", c2: "Khách khoe bánh sinh nhật", c3: "Cuối tuần giảm 10% bánh bắp sữa" },
      tt: { gio: "20:00", c1: "Hàng mới về", c2: "Khách mặc đẹp", c3: "Ưu đãi cuối tuần" },
      spa: { gio: "11:00", c1: "Dịch vụ mới", c2: "Trước – sau của khách", c3: "Ưu đãi cuối tuần" },
    },
    posts: (v) => [1, 3, 5].map((d, i) => ({ inDays: d, time: v.gio, title: v[`c${i + 1}`], content: `${v[`c${i + 1}`]} — nhắn {shop} để đặt nha!` })),
  },
  {
    id: "lich-le", loai: "ld", muc: "lich", phut: 1,
    ten: "Đếm ngược mùa lễ",
    cau: "3 bài nháp đếm ngược tới dịp lễ, nhắc hạn nhận đơn cuối; bạn duyệt mới lên Fanpage.",
    fields: [{ key: "le", label: "Dịp lễ" }, { key: "han", label: "Hạn nhận đơn cuối" }],
    vd: {
      banh: { le: "Noel", han: "18:00 ngày 23/12" },
      tt: { le: "Tết", han: "20:00 ngày 25/01" },
      spa: { le: "Tết", han: "19:00 ngày 26/01" },
    },
    posts: (v) => [
      { inDays: 1, time: "19:30", title: `Còn 10 ngày tới ${v.le}`, content: `Còn 10 ngày tới ${v.le}! Đặt sớm để giữ chỗ nha` },
      { inDays: 4, time: "19:30", title: `Nhận đơn ${v.le}`, content: `{shop} nhận đơn ${v.le} tới ${v.han}` },
      { inDays: 7, time: "09:00", title: `Ngày cuối nhận đơn ${v.le}`, content: `Hôm nay là ngày cuối nhận đơn ${v.le}, tới ${v.han}` },
    ],
  },
  {
    id: "lich-khoe", loai: "ld", muc: "lich", phut: 1,
    ten: "Khách khoe mỗi Chủ nhật",
    cau: "3 bài nháp vào 3 Chủ nhật tới: ảnh khách khoe kèm lời mời nhắn Fanpage đặt hàng.",
    fields: [{ key: "gio", label: "Giờ đăng" }, { key: "mo", label: "Câu mở bài" }],
    vd: {
      banh: { gio: "09:00", mo: "Bánh của khách tuần này" },
      tt: { gio: "20:00", mo: "Khách mặc đẹp tuần này" },
      spa: { gio: "10:00", mo: "Khách trước – sau tuần này" },
    },
    posts: (v) => [0, 1, 2].map((w) => ({ inDays: -1 - w * 7, time: v.gio, title: v.mo, content: `${v.mo} — cảm ơn cả nhà đã tin {shop}! Nhắn Fanpage để đặt nha` })),
  },
]

export function timMau(id: string | null | undefined): Mau | undefined {
  return id ? MAU.find((m) => m.id === id) : undefined
}

/** Ba mẫu phổ biến của một loại (trạng thái trống). */
export function mauPhoBien(loai: LoaiMau): Mau[] {
  const list = MAU.filter((m) => m.loai === loai)
  return [...list.filter((m) => m.pho), ...list.filter((m) => !m.pho)].slice(0, 3)
}

/** Giá trị cuối: gợi ý theo ngành + tên shop + ô người dùng đã sửa. */
export function mauValues(m: Mau, nganh: Nganh, shop: string, edits: MauValues): MauValues {
  return { shop, ...m.vd[nganh], ...edits }
}

/** Ngày giờ đăng của bài nháp: `inDays` ≥ 0 = sau hôm nay N ngày; < 0 = tính từ Chủ nhật tới (−1 = Chủ nhật tới, −8 = Chủ nhật kế đó). */
export function draftTime(inDays: number, time: string, now: Date): Date {
  const [h, mi] = time.split(":").map((x) => Number(x))
  const d = new Date(now)
  d.setSeconds(0, 0)
  if (inDays >= 0) d.setDate(d.getDate() + inDays)
  else {
    const toSunday = ((7 - d.getDay()) % 7) || 7
    d.setDate(d.getDate() + toSunday + (-1 - inDays))
  }
  d.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(mi) ? mi : 0)
  // Giờ đã qua (hôm nay) ⇒ đẩy sang ngày mai.
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
  return d
}
