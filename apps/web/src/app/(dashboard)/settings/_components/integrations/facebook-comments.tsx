"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { HoverLink as Link } from "@/components/app-shell/hover-link"
import { AlertTriangle, ExternalLink, Film, FlaskConical, ImageIcon, Loader2, MessageCircle, Paperclip, Plus, RefreshCw, Search, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { FieldError } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { PhoneFrame, type PhoneLine } from "@/components/fb/phone-frame"
import { Segmented } from "@/components/fb/segmented"
import { useScreenAgent, type ScreenAgentDef } from "@/components/fb/screen-agent"
import { CreateMenu, MauEmpty, MAU_ROUTE, PageLockNote, pageUsable } from "@/components/fb/mau/mau-ui"
import { uploadSocialFile, useSocialPosts } from "@/hooks/use-social"
import { cn } from "@/lib/utils"
import { OptionSelect } from "./option-select"
import { fillName } from "./facebook-flows-sim"
import {
  useCommentReply,
  useCommentRuleMutations,
  useCommentRules,
  useFacebookComments,
  useFacebookPagePosts,
  type CommentActions,
  type CommentDryRun,
  type CommentRule,
  type CommentRuleInput,
  type CommentRuleMedia,
  type CommentStatus,
  type FacebookCommentView,
  type FacebookPageView,
} from "./use-facebook"
import { apiErrorMessage } from "./webhook-types"
import { formatDateTimeShort } from "@/lib/format"
import { foldVi } from "@/lib/fold-vi"

const splitWords = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
const fmtTime = (iso: string) => formatDateTimeShort(iso)

export const COMMENT_STATUS: Record<CommentStatus, { label: string; variant: "success" | "soft" | "secondary" | "destructive" | "outline" }> = {
  done: { label: "Đã xử lý", variant: "success" },
  test: { label: "Chạy thử", variant: "soft" },
  received: { label: "Không luật nào khớp", variant: "outline" },
  skipped: { label: "Bỏ qua (đã trả lời người này)", variant: "secondary" },
  failed: { label: "Facebook từ chối", variant: "destructive" },
  replied: { label: "Nhân viên đã trả lời", variant: "success" },
}

const EMPTY: Omit<CommentRuleInput, "public_reply_media" | "private_reply_media"> = {
  name: "",
  page_id: null,
  post_id: null,
  keywords: [],
  exclude_keywords: [],
  public_replies: ["Mình đã nhắn riêng cho {ten} rồi nhé, bạn xem tin nhắn giúp mình."],
  private_reply: "Chào {ten}! Cảm ơn bạn đã quan tâm. ",
  hide_if_phone: true,
  once_per_user: true,
  mode: "test",
  is_active: true,
}

const mediaWord = (m: Pick<CommentRuleMedia, "type">) => (m.type === "video" ? "video" : "ảnh")
/** «chữ» + ảnh «tên»; chỉ có tệp ⇒ chỉ nêu tệp. */
function quoteWithMedia(text: string, m?: CommentRuleMedia): string {
  const file = m ? `${mediaWord(m)} «${m.name}»` : ""
  if (!text) return file || "“”"
  return file ? `“${text}” kèm ${file}` : `“${text}”`
}

/** Tóm tắt việc Trinity đã làm / sẽ làm cho một bình luận. */
function ActionLines({ a, planned }: { a: CommentActions; planned?: boolean }) {
  const verb = planned ? "Sẽ" : "Đã"
  const rows: Array<{ k: string; text: string; error?: string }> = []
  if (a.public_reply) {
    const pub = a.public_reply
    rows.push({ k: "pub", text: `${verb} trả lời công khai: ${quoteWithMedia(pub.text, pub.media_error ? undefined : pub.media)}`, error: pub.error })
    if (pub.media_error && pub.media) rows.push({ k: "pubm", text: `Chưa kèm được ${mediaWord(pub.media)} «${pub.media.name}»`, error: pub.media_error })
  }
  if (a.private_reply) {
    const pr = a.private_reply
    const waits = !!pr.media && !!pr.text
    rows.push({ k: "pri", text: `${verb} nhắn riêng qua Messenger: ${quoteWithMedia(pr.text, waits ? undefined : pr.media)}`, error: pr.error })
    if (waits && pr.media) {
      const what = `${mediaWord(pr.media)} «${pr.media.name}»`
      if (planned) rows.push({ k: "prim", text: `Sẽ gửi ${what} khi khách nhắn lại (Facebook chỉ cho một tin nhắn riêng)` })
      else if (pr.media_status === "sent") rows.push({ k: "prim", text: `Đã gửi ${what} sau khi khách nhắn lại` })
      else if (pr.media_status === "failed") rows.push({ k: "prim", text: `Chưa gửi được ${what}`, error: pr.media_error ?? "Facebook từ chối" })
      else if (pr.media_status === "cancelled") rows.push({ k: "prim", text: `Không gửi ${what}: ${pr.media_error ?? "luật đã đổi"}` })
      else if (pr.media_status === "sending") rows.push({ k: "prim", text: `Đang gửi ${what}` })
      else if (pr.message_id) rows.push({ k: "prim", text: `Chờ khách nhắn lại để gửi ${what}` })
    }
  }
  if (a.hide) rows.push({ k: "hide", text: `${verb} ẩn bình luận vì có số điện thoại`, error: a.hide.error })
  if (a.phone_saved) rows.push({ k: "phone", text: "Đã lưu số điện thoại vào khách hàng" })
  a.manual?.forEach((m, i) => rows.push({ k: `man${i}`, text: `Nhân viên ${m.mode === "private" ? "nhắn riêng" : "trả lời công khai"}: “${m.text}”` }))
  if (!rows.length) return null
  return (
    <ul className="space-y-0.5 text-xs text-muted-foreground">
      {rows.map((r) => (
        <li key={r.k} className={r.error ? "text-red-600" : undefined}>
          {r.error ? `${r.text.replace(/^(Đã|Sẽ) /, "Chưa ")} — ${r.error}` : r.text}
        </li>
      ))}
    </ul>
  )
}

/** Id Page ghi rõ trong link bài, nếu có. */
export function explicitPageRef(link: string): { kind: "pair" | "id" | "path"; id: string } | null {
  const pair = link.match(/(\d{5,})_\d{5,}/)?.[1]
  if (pair) return { kind: "pair", id: pair }
  const q = link.match(/[?&]id=(\d{5,})/)?.[1]
  if (q) return { kind: "id", id: q }
  const path = link.match(/facebook\.com\/(\d{5,})\/(?:posts|videos|photos)\//)?.[1]
  if (path) return { kind: "path", id: path }
  return null
}


/** Tìm bài ngay trên Fanpage đã chọn (kể cả bài đăng thẳng trên Facebook): tải 100 bài gần nhất một lần, gõ vài chữ để lọc (không phân biệt hoa thường, dấu), chọn bài ⇒ gắn vào luật. */
function PagePostFinder({ page, hint, selectedId, onPick }: { page: FacebookPageView | null; hint: string; selectedId: string; onPick: (postId: string) => void }) {
  const [term, setTerm] = useState("")
  const [active, setActive] = useState(false)
  const search = useFacebookPagePosts(page?.id ?? null, active && !!page)
  const needle = foldVi(term.trim())
  const all = search.data?.data
  const posts = useMemo(() => (all ?? []).filter((p) => !needle || foldVi(p.message).includes(needle)), [all, needle])
  return (
    <div className="flex flex-col gap-1.5" data-testid="page-post-finder">
      <Label htmlFor="cr-find" className="text-xs font-normal text-muted-foreground">Hoặc tìm bài trên Fanpage (cả bài đăng thẳng trên Facebook)</Label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input id="cr-find" type="search" value={term} disabled={!page} onFocus={() => setActive(true)} onChange={(e) => { setTerm(e.target.value); setActive(true) }} maxLength={100}
          placeholder={page ? `Gõ vài chữ trong bài của ${page.name} (bỏ trống = bài mới nhất)` : "Chưa tìm bài được — dán link bài ở trên"} className="h-9 pl-8 pr-9 max-sm:h-11" />
        {page && active && (
          <button type="button" onClick={() => void search.refetch()} disabled={search.isFetching} aria-label="Tải lại danh sách bài"
            className="absolute right-1.5 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
            <RefreshCw className={`size-3.5 ${search.isFetching ? "animate-spin" : ""}`} aria-hidden />
          </button>
        )}
      </div>
      {!page && <p className="text-xs text-muted-foreground">{hint}</p>}
      {page && active && (
        <div className="rounded-md border" data-testid="page-post-results">
          {search.isLoading ? (
            <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />Đang tải bài của Fanpage…</p>
          ) : search.isError ? (
            <p role="alert" className="p-3 text-sm text-destructive">{apiErrorMessage(search.error, "Không tìm được bài trên Fanpage. Thử lại sau.")}</p>
          ) : (all ?? []).length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">Fanpage chưa có bài nào để chọn. Có link bài thì dán vào ô «Chỉ bài này».</p>
          ) : posts.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">Không thấy bài nào khớp trong {search.data?.scanned ?? 0} bài gần nhất của Fanpage. Thử từ khoá khác, hoặc dán link bài ở trên.</p>
          ) : (
            <ul className="max-h-56 divide-y overflow-y-auto">
              {posts.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => onPick(p.id)} aria-pressed={selectedId === p.id}
                    className={`flex w-full items-center gap-3 p-2.5 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none max-sm:min-h-11 ${selectedId === p.id ? "bg-muted" : ""}`}>
                    {p.picture_url && (
                      // eslint-disable-next-line @next/next/no-img-element -- ảnh bài từ Facebook, kích thước nhỏ cố định
                      <img src={p.picture_url} alt="" loading="lazy" className="size-10 shrink-0 rounded object-cover" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-sm">{p.message.replace(/\s+/g, " ").trim() || "(Bài không có chữ)"}</span>
                      <span className="text-xs text-muted-foreground">{p.created_time ? fmtTime(p.created_time) : ""}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {search.data?.has_more && posts.length > 0 && <p className="border-t p-2 text-xs text-muted-foreground">Chỉ tìm trong {search.data.scanned} bài gần nhất. Bài cũ hơn: dán link bài.</p>}
        </div>
      )}
    </div>
  )
}

/** «Khách sẽ thấy»: dưới bài viết (bình luận + trả lời công khai) và tin nhắn riêng — đổi theo chữ đang gõ. */
function CommentPreview({ pageName, sample, publicReply, privateReply, hide, publicMedia = null, privateMedia = null }: { pageName: string; sample: string; publicReply: string; privateReply: string; hide: boolean; publicMedia?: CommentRuleMedia | null; privateMedia?: CommentRuleMedia | null }) {
  const fileLine = (m: CommentRuleMedia, id: string) => ({ kind: "page" as const, id, text: `[${m.type === "video" ? "Video" : "Ảnh"}: ${m.name}]` })
  const under: PhoneLine[] = [
    { kind: "note", id: "post", text: "Bài viết của Fanpage" },
    { kind: "user", id: "cmt", text: sample },
    ...(publicReply ? [{ kind: "page" as const, id: "pub", text: fillName(publicReply) }] : []),
    ...(publicMedia ? [fileLine(publicMedia, "pubm")] : []),
    ...(!publicReply && !publicMedia ? [{ kind: "note" as const, id: "nopub", text: "Không trả lời công khai" }] : []),
    ...(hide ? [{ kind: "note" as const, id: "hide", text: "Bình luận có số điện thoại sẽ bị ẩn, số lưu vào khách hàng" }] : []),
  ]
  const dm: PhoneLine[] = privateReply || privateMedia
    ? [
        { kind: "note", id: "src", text: `Bạn đã bình luận «${sample}»` },
        ...(privateReply ? [{ kind: "page" as const, id: "pri", text: fillName(privateReply) }] : []),
        ...(privateReply && privateMedia ? [{ kind: "user" as const, id: "rep", text: "(khách nhắn lại)" }] : []),
        ...(privateMedia ? [fileLine(privateMedia, "prim")] : []),
      ]
    : [{ kind: "note", id: "none", text: "Không nhắn riêng" }]
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="comment-preview">
      <PhoneFrame pageName={pageName} title="Dưới bài viết — ai cũng thấy" lines={under} />
      <PhoneFrame pageName={pageName} title="Tin nhắn riêng — chỉ người bình luận thấy" lines={dm} footer="Mỗi bình luận chỉ nhắn riêng được 1 tin" />
    </div>
  )
}

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif"
const VIDEO_ACCEPT = "video/mp4,video/quicktime,video/webm"
/** Messenger chỉ nhận tệp đính kèm tới khoảng 25 MB (máy chủ cũng chặn). */
const MESSENGER_MAX_BYTES = 25 * 1024 * 1024

/** Chọn MỘT ảnh/video từ máy: tải vào thư viện media rồi gắn `key` vào luật. `allowVideo = false` ⇒ chỉ ảnh. */
export function MediaPicker({ label, value, onChange, allowVideo }: { label: string; value: CommentRuleMedia | null; onChange: (m: CommentRuleMedia | null) => void; allowVideo: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])
  async function pick(f: File) {
    setError(null)
    const isVideo = f.type.startsWith("video/")
    if (!f.type.startsWith("image/") && !isVideo) return setError("Chỉ nhận ảnh (JPG, PNG, WebP, GIF) hoặc video (MP4, MOV, WebM).")
    if (isVideo && !allowVideo) return setError("Facebook không cho gửi video trong bình luận. Gửi video bằng tin nhắn riêng.")
    if (allowVideo && f.size > MESSENGER_MAX_BYTES) return setError("Tệp quá lớn cho tin nhắn Messenger (tối đa 25 MB). Chọn video ngắn hơn hoặc nén lại.")
    setProgress(0)
    try {
      const item = await uploadSocialFile(f, setProgress)
      setPreview({ key: item.key, url: URL.createObjectURL(f) })
      onChange({ key: item.key, type: item.type, content_type: item.content_type, name: f.name.slice(0, 200) })
    } catch (e) {
      setError(apiErrorMessage(e, "Không tải được tệp lên"))
    } finally {
      setProgress(null)
      if (input.current) input.current.value = ""
    }
  }
  const shown = value && preview?.key === value.key ? preview.url : null
  return (
    <div className="space-y-2" data-testid="media-picker">
      <input ref={input} type="file" hidden accept={allowVideo ? `${IMAGE_ACCEPT},${VIDEO_ACCEPT}` : IMAGE_ACCEPT} aria-label={label}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f) }} />
      {value ? (
        <div className="flex items-center gap-3 rounded-md border border-ax-line p-2">
          {shown && value.type === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element -- ảnh xem trước từ object URL của tệp vừa chọn
            <img src={shown} alt="" className="size-12 shrink-0 rounded object-cover" />
          ) : value.type === "video" ? <Film className="size-6 shrink-0 text-ax-ink-2" aria-hidden /> : <ImageIcon className="size-6 shrink-0 text-ax-ink-2" aria-hidden />}
          <span className="min-w-0 flex-1 truncate text-sm">{value.type === "video" ? "Video" : "Ảnh"}: {value.name}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => input.current?.click()} disabled={progress !== null} className="max-sm:h-11">Đổi</Button>
          <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0 max-sm:size-11" onClick={() => onChange(null)} disabled={progress !== null} aria-label={`Bỏ ${value.type === "video" ? "video" : "ảnh"}`}><X className="size-4" /></Button>
        </div>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()} disabled={progress !== null} className="max-sm:h-11">
          {progress !== null ? <Loader2 className="size-4 animate-spin" /> : <Paperclip className="size-4" />}
          {progress !== null ? `Đang tải lên ${progress}%` : label}
        </Button>
      )}
      {error && <p role="alert" className="text-xs text-ax-danger">{error}</p>}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t border-ax-divider pt-4 first:border-0 first:pt-0">
      <h3 className="text-sm font-semibold text-ax-ink">{title}</h3>
      {children}
    </section>
  )
}

interface RuleForm { name: string; scope: "all" | "one"; post: string; match: "all" | "kw"; keywords: string; exclude: string; replies: string[]; publicMedia: CommentRuleMedia | null; privateReply: string; privateMedia: CommentRuleMedia | null; hide: boolean; once: boolean; live: boolean }
type RuleSource = Omit<CommentRuleInput, "public_reply_media" | "private_reply_media"> & Pick<CommentRule, "public_reply_media" | "private_reply_media">
function formOf(r: RuleSource): RuleForm {
  return {
    name: r.name,
    scope: r.post_id ? "one" : "all",
    post: r.post_id ? `https://www.facebook.com/${r.post_id}` : "",
    match: r.keywords.length ? "kw" : "all",
    keywords: r.keywords.join(", "),
    exclude: r.exclude_keywords.join(", "),
    replies: r.public_replies.length ? r.public_replies : [""],
    publicMedia: r.public_reply_media ?? null,
    privateReply: r.private_reply ?? "",
    privateMedia: r.private_reply_media ?? null,
    hide: r.hide_if_phone,
    once: r.once_per_user,
    live: r.mode === "live",
  }
}

const POST_SCOPES = [{ value: "all", label: "Mọi bài" }, { value: "one", label: "Một bài" }] as const
const MATCH_MODES = [{ value: "all", label: "Mọi bình luận" }, { value: "kw", label: "Bình luận có từ khoá" }] as const

/**
 * Ngăn sửa luật (thiết kế 12/2026): luật thuộc Fanpage đang chọn ở thanh bên — không còn ô chọn Fanpage. Luật cũ
 * «Mọi Fanpage» giữ nguyên phạm vi khi sửa.
 */
function RuleEditor({ rule, page, pages, onDone, onClose, onRemoved }: { rule: CommentRule | null; page: FacebookPageView; pages: FacebookPageView[]; onDone: (id: number) => void; onClose: () => void; onRemoved: () => void }) {
  const m = useCommentRuleMutations()
  const init = formOf(rule ?? { ...EMPTY, page_id: page.page_id })
  const [name, setName] = useState(init.name)
  const [scope, setScope] = useState<"all" | "one">(init.scope)
  const [post, setPost] = useState(init.post)
  const [match, setMatch] = useState<"all" | "kw">(init.match)
  const [keywords, setKeywords] = useState(init.keywords)
  const [exclude, setExclude] = useState(init.exclude)
  const [replies, setReplies] = useState<string[]>(init.replies)
  const [publicMedia, setPublicMedia] = useState<CommentRuleMedia | null>(init.publicMedia)
  const [privateReply, setPrivateReply] = useState(init.privateReply)
  const [privateMedia, setPrivateMedia] = useState<CommentRuleMedia | null>(init.privateMedia)
  const [hide, setHide] = useState(init.hide)
  const [once, setOnce] = useState(init.once)
  const [live, setLive] = useState(init.live)
  const form: RuleForm = { name, scope, post, match, keywords, exclude, replies, publicMedia, privateReply, privateMedia, hide, once, live }
  const resetFrom = (f: RuleForm) => {
    setName(f.name); setScope(f.scope); setPost(f.post); setMatch(f.match); setKeywords(f.keywords); setExclude(f.exclude)
    setReplies(f.replies); setPublicMedia(f.publicMedia); setPrivateReply(f.privateReply); setPrivateMedia(f.privateMedia)
    setHide(f.hide); setOnce(f.once); setLive(f.live)
  }
  // Bản trên máy chủ đổi (trợ lý AI sửa, người khác sửa, vừa lưu): ngăn đang sạch ⇒ nạp bản mới; đang sửa dở ⇒ báo, không ghi đè.
  const base = useRef(init)
  const [stale, setStale] = useState(false)
  const serverForm = rule ? formOf(rule) : null
  const serverKey = serverForm ? JSON.stringify(serverForm) : ""
  useEffect(() => {
    if (!serverForm || serverKey === JSON.stringify(base.current)) return
    if (JSON.stringify(form) === JSON.stringify(base.current)) { resetFrom(serverForm); setStale(false) }
    else setStale(true)
    base.current = serverForm
  }, [serverKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const [confirm, setConfirm] = useState(false)
  // Lỗi hiện ngay trong ngăn sửa (toast có thể bị che ⇒ người dùng tưởng đã lưu).
  const [error, setError] = useState<string | null>(null)
  const pending = m.create.isPending || m.update.isPending
  const social = useSocialPosts()
  const allPages = rule && rule.page_id === null
  const rulePage = rule?.page_id ? pages.find((p) => p.page_id === rule.page_id) : page
  // Bài Trinity đã đăng lên Fanpage này: link có sẵn id <page>_<post> ⇒ chọn thẳng.
  const recent = (social.data?.data ?? [])
    .flatMap((p) => p.targets.filter((t) => t.network === "facebook" && t.status === "published" && t.url && /\d+_\d+/.test(t.url)).map((t) => ({ url: t.url as string, label: p.content.replace(/\s+/g, " ").slice(0, 60) })))
    .filter((x) => allPages || new RegExp(`(^|\\D)${rulePage?.page_id ?? page.page_id}_\\d+`).test(x.url))
    .slice(0, 10)
  const searchPage = rulePage && rulePage.is_active ? rulePage : null
  const searchHint = rulePage ? "Fanpage này đang tắt hoặc đã ngắt kết nối nên chưa tìm bài được. Bật lại Fanpage hoặc dán link bài." : "Fanpage của luật này không còn kết nối với Trinity nên không tìm được bài. Kết nối lại Fanpage, hoặc dán link bài."
  const firstWord = match === "kw" ? splitWords(keywords)[0] : undefined
  const sample = firstWord ? `${firstWord} shop ơi` : "Cho mình hỏi với"

  function save() {
    setError(null)
    const fail = (msg: string) => { setError(msg); toast.error(msg) }
    const postRaw = scope === "one" ? post.trim() : ""
    let effectivePage = rule ? rule.page_id : page.page_id
    const ref = explicitPageRef(postRaw)
    const connected = (id: string) => pages.some((p) => p.page_id === id)
    if (ref?.kind === "pair" && !connected(ref.id)) return fail("Bài này thuộc một Fanpage chưa nối với Trinity. Nối Fanpage đó trước, hoặc dán link bài của Fanpage đã nối.")
    if (ref && connected(ref.id) && effectivePage && ref.id !== effectivePage) return fail("Bài này thuộc Fanpage khác. Đổi Fanpage đang làm việc ở thanh bên, hoặc dán đúng link bài.")
    // Luật cũ «Mọi Fanpage» gắn vào một bài ⇒ gán Page của bài (đoán được) hoặc Page đang chọn.
    if (postRaw && !effectivePage) effectivePage = ref && connected(ref.id) ? ref.id : page.page_id
    if (scope === "one" && !postRaw) return fail("Dán link bài hoặc chọn một bài của Fanpage")
    const body: CommentRuleInput = {
      name: name.trim(),
      page_id: effectivePage,
      post_id: postRaw || null,
      keywords: match === "kw" ? splitWords(keywords) : [],
      exclude_keywords: splitWords(exclude),
      public_replies: replies.map((x) => x.trim()).filter(Boolean),
      private_reply: privateReply.trim() || null,
      public_reply_media: publicMedia?.key ?? null,
      private_reply_media: privateMedia?.key ?? null,
      hide_if_phone: hide,
      once_per_user: once,
      mode: live ? "live" : "test",
      is_active: rule?.is_active ?? true,
    }
    if (!body.name) return fail("Đặt tên cho luật")
    if (match === "kw" && !body.keywords.length) return fail("Nhập ít nhất một từ khoá, hoặc chọn «Mọi bình luận».")
    if (!body.public_replies.length && !body.private_reply && !body.public_reply_media && !body.private_reply_media && !body.hide_if_phone) return fail("Luật cần ít nhất một việc: trả lời công khai, nhắn riêng hoặc ẩn bình luận có số điện thoại.")
    const done = {
      onSuccess: (r: CommentRule) => { base.current = formOf(r); resetFrom(base.current); setStale(false); toast.success(rule ? "Đã lưu luật — áp dụng cho bình luận mới từ bây giờ" : "Đã tạo luật ở chế độ chạy thử"); onDone(r.id) },
      onError: (e: unknown) => fail(apiErrorMessage(e, "Không lưu được luật")),
    }
    if (rule) m.update.mutate({ id: rule.id, ...body }, done)
    else m.create.mutate(body, done)
  }

  return (
    <section aria-label={rule ? `Sửa luật ${rule.name}` : "Luật mới"} className="space-y-4 rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-4 shadow-ax-card" data-testid="rule-editor">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor="cr-name">Tên luật</Label>
          <Input id="cr-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Gửi bảng giá khi khách hỏi giá" className="max-sm:h-11" />
        </div>
        {rule && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <Switch checked={rule.is_active} disabled={m.update.isPending}
              onCheckedChange={(v) => m.update.mutate({ id: rule.id, is_active: v === true }, { onSuccess: () => toast.success(v ? "Đã bật luật" : "Đã tắt luật"), onError: (e) => toast.error(apiErrorMessage(e, "Không đổi được")) })}
              aria-label="Bật luật" />{rule.is_active ? "Đang bật" : "Đang tắt"}
          </label>
        )}
      </div>

      {stale && rule && (
        <p role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-ax-warn-soft px-3 py-2 text-sm text-ax-ink">
          Luật này vừa được sửa ở nơi khác.
          <Button type="button" size="sm" variant="outline" onClick={() => { resetFrom(formOf(rule)); setStale(false) }} className="max-sm:h-11">Tải bản mới (bỏ phần đang sửa)</Button>
        </p>
      )}
      <Section title="Áp dụng cho">
        {allPages && <p className="text-xs text-ax-ink-2">Luật này áp cho mọi Fanpage (tạo trước đây). Gắn vào một bài thì luật chỉ còn chạy trên Fanpage của bài đó.</p>}
        <div className="space-y-1.5">
          <p className="text-sm text-ax-ink-2">Bài đăng</p>
          <Segmented label="Bài đăng" value={scope} options={POST_SCOPES} onChange={(v) => { setScope(v); setError(null) }} />
        </div>
        {scope === "one" && (
          <div className="space-y-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="cr-post" className="text-xs font-normal text-muted-foreground">Chỉ bài này (dán link bài)</Label>
              <Input id="cr-post" value={post} onChange={(e) => setPost(e.target.value)} placeholder="Dán link bài" className="h-9 max-sm:h-11" />
            </div>
            {recent.length > 0 && (
              <OptionSelect label="Hoặc chọn bài Trinity đã đăng" value={recent.some((x) => x.url === post) ? post : ""} onChange={setPost} options={recent.map((x) => ({ value: x.url, label: x.label }))} placeholder="Chọn bài" className="h-9 w-full max-sm:h-11" />
            )}
            <PagePostFinder page={searchPage} hint={searchHint} selectedId={post.replace("https://www.facebook.com/", "")} onPick={(id) => { setError(null); setPost(`https://www.facebook.com/${id}`) }} />
          </div>
        )}
      </Section>

      <Section title="Trả lời khi">
        <Segmented label="Trả lời khi" value={match} options={MATCH_MODES} onChange={(v) => { setMatch(v); setError(null) }} />
        {match === "all" ? (
          <p className="text-xs text-ax-ink-2" data-testid="match-all-hint">Ai bình luận gì cũng được trả lời (trừ bình luận có từ bị bỏ qua bên dưới).</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="cr-kw">Bình luận có một trong các từ (cách nhau dấu phẩy)</Label>
            <Input id="cr-kw" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="giá, inbox, tư vấn" className="max-sm:h-11" />
            <p className="text-xs text-ax-ink-2">Không phân biệt hoa thường, có dấu hay không. Bình luận không có từ nào trong danh sách thì luật KHÔNG trả lời.</p>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cr-ex">Bỏ qua nếu có</Label>
          <Input id="cr-ex" value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder="lừa đảo, spam" className="max-sm:h-11" />
        </div>
      </Section>

      <Section title="Trả lời công khai">
        <p className="text-xs text-ax-ink-2">Mỗi lần Trinity chọn ngẫu nhiên một câu để đỡ trùng lặp.</p>
        <ul className="space-y-2">
          {replies.map((r, i) => (
            <li key={i} className="flex items-center gap-2">
              <Input value={r} maxLength={2000} onChange={(e) => setReplies((all) => all.map((x, k) => (k === i ? e.target.value : x)))} aria-label={`Câu trả lời công khai ${i + 1}`} className="max-sm:h-11" />
              <Button type="button" size="icon" variant="ghost" className="size-9 shrink-0 max-sm:size-11" disabled={replies.length <= 1 && !r} onClick={() => setReplies((all) => (all.length <= 1 ? [""] : all.filter((_x, k) => k !== i)))} aria-label={`Bỏ câu ${i + 1}`}>
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
        <Button type="button" size="sm" variant="outline" disabled={replies.length >= 10} onClick={() => setReplies((all) => [...all, ""])} className="max-sm:h-11"><Plus className="size-4" />Thêm câu</Button>
        <MediaPicker label="Kèm ảnh từ máy" value={publicMedia} onChange={setPublicMedia} allowVideo={false} />
        <p className="text-xs text-ax-ink-2">Một ảnh JPG, PNG, WebP hoặc GIF đi kèm câu trả lời. Facebook không cho gửi video trong bình luận — gửi video bằng tin nhắn riêng.</p>
      </Section>

      <Section title="Nhắn riêng vào Messenger">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="cr-pri">Nhắn riêng qua Messenger</Label>
          <Textarea id="cr-pri" rows={4} value={privateReply} maxLength={2000} onChange={(e) => setPrivateReply(e.target.value)} />
          <p className="text-xs text-ax-ink-2">Viết <code>{"{ten}"}</code> để chèn tên khách. Facebook chỉ cho nhắn riêng một tin cho mỗi bình luận, trong 7 ngày; khách trả lời thì tin về Hộp thư.</p>
        </div>
        <MediaPicker label="Kèm ảnh hoặc video từ máy" value={privateMedia} onChange={setPrivateMedia} allowVideo />
        <p className="text-xs text-ax-ink-2" data-testid="private-media-hint">
          {privateMedia && privateReply.trim()
            ? "Có cả chữ và tệp: Facebook chỉ cho nhắn riêng MỘT tin, nên Trinity gửi chữ trước; ảnh/video gửi tự động ngay khi khách nhắn lại (trong 7 ngày). Khách không nhắn lại thì không nhận được tệp — muốn chắc khách thấy tệp, bỏ trống phần chữ."
            : "Bỏ trống phần chữ và chỉ chọn ảnh/video thì tệp chính là tin nhắn riêng, gửi ngay."}
        </p>
      </Section>

      <Section title="Khách sẽ thấy">
        <CommentPreview pageName={rulePage?.name ?? page.name} sample={sample} publicReply={replies.find((x) => x.trim()) ?? ""} privateReply={privateReply.trim()} hide={hide} publicMedia={publicMedia} privateMedia={privateMedia} />
      </Section>

      <Section title="Bảo vệ">
        <div className="space-y-3">
          <label className="flex items-center justify-between gap-3 text-sm">Ẩn bình luận có số điện thoại (số vẫn được lưu vào khách hàng)<Switch checked={hide} onCheckedChange={setHide} aria-label="Ẩn bình luận có số điện thoại" /></label>
          <label className="flex items-center justify-between gap-3 text-sm">Mỗi người chỉ được trả lời một lần mỗi bài<Switch checked={once} onCheckedChange={setOnce} aria-label="Mỗi người một lần mỗi bài" /></label>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>Chạy thật<span className="block text-xs text-ax-ink-2">Tắt = chạy thử: chỉ ghi lại việc sẽ làm, không gửi gì lên Facebook.</span></span>
            <Switch checked={live} onCheckedChange={setLive} aria-label="Chạy thật" />
          </label>
        </div>
      </Section>

      {error && <p role="alert" className="rounded-md bg-ax-danger-soft px-3 py-2 text-sm text-ax-danger" data-testid="rule-form-error">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t border-ax-divider pt-4">
        {rule && <Button type="button" variant="ghost" onClick={() => setConfirm(true)} className="text-ax-danger max-sm:h-11"><Trash2 className="size-4" />Xoá luật</Button>}
        <span className="flex-1" />
        <Button type="button" variant="ghost" onClick={onClose} disabled={pending} className="max-sm:h-11">Huỷ</Button>
        <Button type="button" variant="ax-primary" onClick={save} disabled={pending} className="max-sm:h-11">{pending && <Loader2 className="size-4 animate-spin" />}Lưu luật</Button>
      </div>
      {rule && (
        <ConfirmDialog open={confirm} onOpenChange={setConfirm} pending={m.remove.isPending} title={`Xoá luật "${rule.name}"?`} description="Bình luận đã xử lý vẫn được giữ lại. Muốn tạm dừng thì tắt luật thay vì xoá."
          onConfirm={() => m.remove.mutate(rule.id, { onSuccess: () => { setConfirm(false); toast.success("Đã xoá luật"); onRemoved() }, onError: (e) => toast.error(apiErrorMessage(e, "Không xoá được")) })} />
      )}
    </section>
  )
}

function ruleState(r: CommentRule): { dot: string; label: string } {
  if (!r.is_active) return { dot: "bg-ax-ink-3", label: "Đang tắt" }
  if (r.mode === "test") return { dot: "bg-ax-warn", label: "Đang chạy thử" }
  return { dot: "bg-ax-success", label: "Đang chạy" }
}

function RuleList({ rules, selected, onSelect }: { rules: CommentRule[]; selected: number | "new" | null; onSelect: (id: number) => void }) {
  return (
    <section aria-labelledby="rules-t" className="self-start rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-2 shadow-ax-card">
      <h3 id="rules-t" className="px-2 py-1.5 text-sm font-semibold text-ax-ink">Luật</h3>
      <ul>
        {rules.map((r) => {
          const st = ruleState(r)
          return (
            <li key={r.id}>
              <button type="button" onClick={() => onSelect(r.id)} aria-current={selected === r.id ? "true" : undefined} data-testid="comment-rule"
                className={cn("flex w-full items-start gap-2.5 rounded-[10px] px-2 py-2 text-left outline-none focus-visible:shadow-[var(--ax-focus-ring)] max-sm:min-h-11",
                  selected === r.id ? "bg-ax-primary-soft" : "hover:bg-ax-hover")}>
                <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", st.dot)} aria-hidden />
                <span className="min-w-0">
                  <b className="block truncate text-sm font-semibold text-ax-ink">{r.name}</b>
                  <span className="block text-xs text-ax-ink-2">{r.post_id ? "Một bài" : "Mọi bài"} · {st.label}{r.page_id === null ? " · mọi Fanpage" : ""}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function TryRule({ pageId, inputRef }: { pageId: string; inputRef?: React.Ref<HTMLInputElement> }) {
  const m = useCommentRuleMutations()
  const [text, setText] = useState("")
  const [res, setRes] = useState<CommentDryRun | null>(null)
  const run = () =>
    m.dryRun.mutate({ message: text, page_id: pageId, from_name: "Lan" }, { onSuccess: setRes, onError: (e) => toast.error(apiErrorMessage(e, "Không thử được")) })
  return (
    <Card>
      <CardContent className="space-y-2 py-4">
        <p className="flex items-center gap-1.5 font-medium"><FlaskConical className="size-4" />Chạy thử với một bình luận mẫu</p>
        <p className="text-xs text-muted-foreground">Gõ một bình luận mẫu để xem Trinity sẽ làm gì. Không gửi gì lên Facebook.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} placeholder="Cho mình xin giá với ạ" className="max-sm:h-11" aria-label="Bình luận mẫu" />
          <Button variant="outline" onClick={run} disabled={!text.trim() || m.dryRun.isPending} className="max-sm:h-11">{m.dryRun.isPending && <Loader2 className="mr-1 size-4 animate-spin" />}Thử</Button>
        </div>
        {res && (
          <div className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm" data-testid="dry-run-result">
            {res.matched_rule ? <p>Khớp luật <b>{res.matched_rule.name}</b>{res.matched_rule.mode === "test" && " (đang chạy thử)"}</p> : <p>Không luật nào khớp: Trinity chỉ lưu bình luận và tạo khách hàng.</p>}
            {res.phone_found && <p className="text-xs text-muted-foreground">Thấy số điện thoại: {res.phone_found}</p>}
            <ActionLines a={res.actions} planned />
          </div>
        )}
      </CardContent>
    </Card>
  )
}

/** Ô trả lời tay: công khai dưới bình luận, hoặc nhắn riêng qua Messenger (Facebook cho 1 lần, trong 7 ngày). */
export function ReplyBox({ c, onSent }: { c: Pick<FacebookCommentView, "id" | "can_private_reply">; onSent?: () => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState("")
  const [mode, setMode] = useState<"public" | "private">("public")
  const reply = useCommentReply()
  if (!open) {
    return (
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} className="max-sm:h-11" data-testid="comment-reply-open">
        <MessageCircle className="mr-1 size-3.5" />Trả lời
      </Button>
    )
  }
  const send = () =>
    reply.mutate(
      { id: c.id, text: text.trim(), mode },
      {
        onSuccess: () => {
          toast.success(mode === "private" ? "Đã nhắn riêng cho khách qua Messenger." : "Đã trả lời dưới bình luận.")
          setText("")
          setOpen(false)
          onSent?.()
        },
        onError: (err) => toast.error(apiErrorMessage(err, "Không gửi được trả lời.")),
      },
    )
  return (
    <div className="space-y-2 rounded-lg border p-2" data-testid="comment-reply-box">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Cách trả lời">
        <Button type="button" size="sm" variant={mode === "public" ? "secondary" : "ghost"} aria-pressed={mode === "public"} onClick={() => setMode("public")} className="max-sm:h-11">Trả lời công khai</Button>
        <Button type="button" size="sm" variant={mode === "private" ? "secondary" : "ghost"} aria-pressed={mode === "private"} disabled={c.can_private_reply === false} onClick={() => setMode("private")} className="max-sm:h-11" title={c.can_private_reply === false ? "Đã nhắn riêng hoặc bình luận quá 7 ngày" : undefined}>Nhắn riêng (Messenger)</Button>
      </div>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={2000} placeholder={mode === "private" ? "Tin nhắn riêng gửi tới khách…" : "Trả lời hiện công khai dưới bình luận…"} aria-label="Nội dung trả lời" />
      {mode === "private" && <p className="text-xs text-muted-foreground">Facebook chỉ cho nhắn riêng một lần cho mỗi bình luận, trong 7 ngày. Sau đó trò chuyện tiếp ở Hộp thư.</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} className="max-sm:h-11">Huỷ</Button>
        <Button type="button" size="sm" disabled={!text.trim() || reply.isPending} onClick={send} className="max-sm:h-11" data-testid="comment-reply-send">
          {reply.isPending && <Loader2 className="mr-1 size-3.5 animate-spin" />}Gửi
        </Button>
      </div>
    </div>
  )
}

function CommentRow({ c }: { c: FacebookCommentView }) {
  const st = COMMENT_STATUS[c.status] ?? COMMENT_STATUS.received
  return (
    <li className="space-y-1 border-b py-3 last:border-0" data-testid="comment-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm"><b>{c.from_name ?? "Người dùng Facebook"}</b> <span className="text-xs text-muted-foreground">· {c.page_name} · {fmtTime(c.commented_at)}</span></p>
        <Badge variant={st.variant}>{st.label}</Badge>
      </div>
      <p className="whitespace-pre-wrap text-sm">{c.message || <i className="text-muted-foreground">(không có chữ)</i>}</p>
      <ActionLines a={c.actions} planned={c.status === "test"} />
      {c.note && c.status !== "test" && <p className="text-xs text-muted-foreground">{c.note}</p>}
      <div className="flex flex-wrap gap-3 text-xs">
        <a href={c.post_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline">Xem bài <ExternalLink className="size-3" /></a>
        {c.contact_id && <Link href={`/contacts/${c.contact_id}`} className="text-primary underline-offset-2 hover:underline">Mở khách hàng</Link>}
        {c.answered === false && <span className="font-medium text-amber-700 dark:text-amber-300">Chưa ai trả lời</span>}
      </div>
      <ReplyBox c={c} />
    </li>
  )
}

const EMPTY_LIST: CommentRule[] = []

/** Luật chỉ đọc (Fanpage đã gỡ / chưa chọn Page): vẫn tắt và xoá được. */
function ReadOnlyRules({ rules, title }: { rules: CommentRule[]; title: string }) {
  const m = useCommentRuleMutations()
  const [del, setDel] = useState<CommentRule | null>(null)
  return (
    <section aria-label={title} className="space-y-2 rounded-[var(--ax-radius-card)] border border-ax-line bg-ax-surface p-4 shadow-ax-card" data-testid="rules-readonly">
      <h3 className="text-sm font-semibold text-ax-ink">{title}</h3>
      <ul className="divide-y divide-ax-divider">
        {rules.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 py-2">
            <span className="min-w-0 flex-1">
              <b className="block truncate text-sm text-ax-ink">{r.name}</b>
              <span className="text-xs text-ax-ink-2">{r.page_id === null ? "Mọi Fanpage" : "Fanpage đã gỡ"} · {ruleState(r).label}</span>
            </span>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Switch checked={r.is_active} disabled={m.update.isPending} aria-label={`Bật/tắt luật ${r.name}`}
                onCheckedChange={(v) => m.update.mutate({ id: r.id, is_active: v === true }, { onError: (e) => toast.error(apiErrorMessage(e, "Không đổi được")) })} />
              {r.is_active ? "Bật" : "Tắt"}
            </label>
            <Button size="sm" variant="ghost" className="text-ax-danger max-sm:h-11" onClick={() => setDel(r)} aria-label={`Xoá luật ${r.name}`}><Trash2 className="size-4" /></Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} pending={m.remove.isPending} title={`Xoá luật "${del?.name ?? ""}"?`} description="Bình luận đã xử lý vẫn được giữ lại."
        onConfirm={() => { if (del) m.remove.mutate(del.id, { onSuccess: () => { toast.success("Đã xoá luật"); setDel(null) }, onError: (e) => toast.error(apiErrorMessage(e, "Không xoá được")) }) }} />
    </section>
  )
}

/**
 * Tự động › Bình luận → nhắn riêng: luật của Fanpage đang chọn (và luật cũ «Mọi Fanpage») ở cột trái, ngăn sửa có
 * «Khách sẽ thấy» ở cột phải; chạy thử với bình luận mẫu; bình luận gần đây của Fanpage này + trả lời tay.
 * `selected` = luật được trỏ tới (`?luat=`, vd vừa tạo từ Thư viện mẫu).
 */
export function FacebookComments({ page, pages, enabled, selected, onSwitchPage }: { page: FacebookPageView | null; pages: FacebookPageView[]; enabled: boolean; selected?: number; onSwitchPage?: (pageId: string) => void }) {
  const rules = useCommentRules(true)
  const [onlyUnanswered, setOnlyUnanswered] = useState(false)
  const comments = useFacebookComments(true, onlyUnanswered)
  const pageId = page?.page_id ?? null
  const mine = useMemo(() => (rules.data ?? EMPTY_LIST).filter((r) => r.page_id === pageId || r.page_id === null), [rules.data, pageId])
  const [editing, setEditing] = useState<number | "new" | null>(selected ?? null)
  // Tăng ⇒ dựng lại ngăn sửa (Huỷ = bỏ thay đổi chưa lưu).
  const [rev, setRev] = useState(0)
  // Đổi Fanpage ở thanh bên ⇒ bỏ luật đang sửa của Page cũ.
  const lastPage = useRef(pageId)
  useEffect(() => {
    if (lastPage.current === pageId) return
    const prev = lastPage.current
    lastPage.current = pageId
    // Page vừa tải xong (trước đó chưa có) ⇒ giữ luật được trỏ tới (`?luat=`); đổi Page ⇒ chỉ giữ luật thuộc Page mới.
    if (prev !== null) setEditing((e) => (typeof e === "number" && rules.data?.some((r) => r.id === e && (r.page_id === pageId || r.page_id === null)) ? e : null))
  }, [pageId, rules.data])
  // `?luat=` (kể cả đổi khi màn đang mở): chọn luật đó; thuộc Fanpage khác còn nối ⇒ đổi Fanpage đang làm việc.
  const handled = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!selected || handled.current === selected || !rules.data) return
    handled.current = selected
    setEditing(selected)
    const r = rules.data.find((x) => x.id === selected)
    if (r?.page_id && r.page_id !== pageId && pages.some((p) => p.page_id === r.page_id)) onSwitchPage?.(r.page_id)
  }, [selected, rules.data, pageId, pages, onSwitchPage])
  const usable = pageUsable(page)
  // Luật của Fanpage không còn trong danh sách (hoặc chưa có Page nào): chỉ đọc, vẫn tắt / xoá được.
  const orphans = useMemo(() => (rules.data ?? EMPTY_LIST).filter((r) => (page ? r.page_id !== null && !pages.some((p) => p.page_id === r.page_id) : true)), [rules.data, page, pages])
  // Luật được trỏ tới không thuộc Page này ⇒ rơi về luật đầu tiên.
  const current = editing === "new" ? null : mine.find((r) => r.id === editing) ?? mine[0] ?? null
  const shown: number | "new" | null = editing === "new" ? "new" : current?.id ?? null
  const tryRef = useRef<HTMLInputElement>(null)
  const startNew = useCallback(() => setEditing("new"), [])
  const focusTry = useCallback(() => { tryRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); tryRef.current?.focus({ preventScroll: true }) }, [])
  const hasPage = usable
  const agent = useMemo<ScreenAgentDef>(() => ({
    name: "Bình luận",
    role: "Dựng luật bình luận → nhắn riêng",
    actions: [
      { label: "Chọn mẫu luật dựng sẵn", hint: "Thư viện mẫu, lọc mẫu bình luận", href: `${MAU_ROUTE}?loai=bl` },
      // Chạy thử / tạo luật cần Fanpage đang chọn — chưa có thì không hiện (không nút chết).
      ...(hasPage
        ? [
            { label: "Chạy thử luật với câu bình luận mẫu", hint: "Không gửi gì lên Facebook", onClick: focusTry },
            { label: "Tạo luật từ đầu", hint: "Tự đặt từ khoá và câu trả lời", onClick: startNew },
          ]
        : []),
    ],
    asks: [
      "Ai bình luận «giá» dưới bài mới nhất thì nhắn riêng bảng giá",
      "Bật ẩn bình luận có số điện thoại cho các luật đang chạy",
      "Viết thêm 3 câu trả lời công khai cho luật đang chọn để đỡ trùng lặp",
    ],
    can: ["Tạo, sửa, tắt luật bình luận", "Viết câu trả lời công khai nhiều biến thể", "Bật ẩn bình luận có số điện thoại", "Chạy thử luật với câu bình luận mẫu"],
    limits: ["Không xoá luật — bạn xoá tay", "Facebook chỉ cho nhắn riêng 1 tin mỗi bình luận, trong 7 ngày", "Tin nhắn riêng chỉ có chữ, không kèm nút"],
  }), [focusTry, startNew, hasPage])
  useScreenAgent(agent)

  const recent = (comments.data ?? []).filter((c) => !pageId || c.page_id === pageId)
  const empty = rules.isSuccess && mine.length === 0 && editing !== "new"
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ax-ink-2">Bình luận có từ khoá → trả lời công khai và nhắn riêng vào Messenger. Luật mới ở chế độ chạy thử, xem kết quả ổn rồi mới bật chạy thật.</p>
        {!empty && <CreateMenu loai="bl" label="Thêm luật" onScratch={startNew} disabled={!usable} scratchHint="Tự đặt từ khoá và câu trả lời" />}
      </div>
      {!enabled && (
        <p className="flex items-start gap-2 rounded-lg bg-ax-warn-soft p-3 text-sm text-ax-ink">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-ax-warn" />Ứng dụng Facebook của công ty chưa được cấp quyền đọc và trả lời bình luận. Bạn vẫn soạn luật trước được; khi bật xong, kết nối lại Fanpage là Trinity bắt đầu nhận bình luận.
        </p>
      )}
      {rules.isLoading && <div className="flex items-center gap-2 text-sm text-ax-ink-2"><Loader2 className="size-4 animate-spin" /> Đang tải...</div>}
      {rules.isError && <FieldError>Không tải được luật.</FieldError>}
      {!usable && <PageLockNote page={page} what="tạo luật mới" />}
      {empty && page && <MauEmpty loai="bl" title="Chưa có luật bình luận nào" onScratch={startNew} disabled={!usable} />}
      {!empty && rules.isSuccess && page && (
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          {mine.length > 0 ? <RuleList rules={mine} selected={shown} onSelect={setEditing} /> : <span className="max-lg:hidden" />}
          {(current || editing === "new") && (
            <RuleEditor key={`${pageId}-${shown}-${rev}`} rule={current} page={page} pages={pages}
              onDone={(id) => setEditing(id)} onClose={() => (editing === "new" ? setEditing(null) : setRev((x) => x + 1))} onRemoved={() => setEditing(null)} />
          )}
        </div>
      )}
      {orphans.length > 0 && <ReadOnlyRules rules={orphans} title={page ? "Luật của Fanpage đã gỡ" : "Luật đã có"} />}
      {page && <TryRule pageId={page.page_id} inputRef={tryRef} />}
      <Card>
        <CardContent className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Bình luận gần đây</h3>
            <div className="flex gap-1" role="group" aria-label="Lọc bình luận">
              <Button type="button" size="sm" variant={onlyUnanswered ? "ghost" : "secondary"} aria-pressed={!onlyUnanswered} onClick={() => setOnlyUnanswered(false)} className="max-sm:h-11">Tất cả</Button>
              <Button type="button" size="sm" variant={onlyUnanswered ? "secondary" : "ghost"} aria-pressed={onlyUnanswered} onClick={() => setOnlyUnanswered(true)} className="max-sm:h-11" data-testid="comments-unanswered">Chưa trả lời</Button>
            </div>
          </div>
          {comments.isSuccess && recent.length === 0 && <p className="pt-2 text-sm text-muted-foreground">{onlyUnanswered ? "Không còn bình luận nào chờ trả lời." : "Chưa có bình luận nào về Trinity."}</p>}
          {comments.isError && <p className="pt-2 text-sm text-red-600">Không tải được bình luận.</p>}
          <ul>{recent.map((c) => <CommentRow key={c.id} c={c} />)}</ul>
        </CardContent>
      </Card>
    </div>
  )
}
