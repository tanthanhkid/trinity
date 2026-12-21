import { can, type Grants, type OrgFeatures, type Permission } from "@trinity/rbac"
import type { InboxChannel } from "@/components/inbox/inbox-ui"

/**
 * Kênh nào hiện ở màn Hộp thư `/inbox` — ĐÚNG luật của hai hộp thư sẵn có trong Cài đặt > Kết nối & AI
 * (`integrations-meta.ts`), không nới thêm:
 *   - cả khung "Kết nối & AI" tắt theo công tắc tổ chức `integrations` ⇒ không kênh nào;
 *   - Zalo OA: quyền `contacts.update` + công tắc `zalo_oa` (BE `@RequireOrgFeature('zalo_oa')` trả 403 khi tắt);
 *   - Facebook Messenger: quyền `contacts.update` (mọi thành viên trả lời hộp thư; kết nối Page mới cần Quản trị) + công tắc
 *     `facebook_page` (mục "Fanpage Facebook").
 * `features` không truyền (đang tải) ⇒ coi như bật, giống sidebar (fail-open chỉ cho việc ẩn/hiện; BE vẫn kiểm quyền).
 */
export const INBOX_CHANNEL_PERMISSION: Record<InboxChannel, Permission> = {
  zalo: "contacts.update",
  facebook: "contacts.update",
}

export function inboxChannels(grants: Grants, features?: OrgFeatures): InboxChannel[] {
  // Công tắc riêng của Hộp thư (Cài đặt › Tính năng); từng kênh còn theo công tắc của kênh đó.
  if (features && features.inbox === false) return []
  const out: InboxChannel[] = []
  if (can(grants, INBOX_CHANNEL_PERMISSION.zalo) && !(features && features.zalo_oa === false)) out.push("zalo")
  if (can(grants, INBOX_CHANNEL_PERMISSION.facebook) && !(features && features.facebook_page === false)) out.push("facebook")
  return out
}

/**
 * Màn nào của Hộp thư hiện (thiết kế «Tương tác Facebook»: giao diện chỉ Facebook — một danh sách Messenger + bình luận).
 * Hộp thư Zalo OA KHÔNG còn tab, chỉ mở bằng link cũ `?kenh=zalo` (hoặc `?hoi_thoai=zalo-<id>` của tab «Tất cả» cũ) — hoặc
 * khi tổ chức chỉ có Zalo OA. Mọi giá trị cũ khác (`tuong-tac`, `tat-ca`, `facebook`) về màn Facebook.
 */
export type InboxView = InboxChannel

export function pickInboxView(kenh: string | null, hoiThoai: string | null, channels: readonly InboxChannel[], tt: string | null = null): InboxView | null {
  if (channels.length === 0) return null
  // Link cũ: `?kenh=zalo`, `?hoi_thoai=zalo-<id>` (tab «Tất cả»), `?tt=zalo-thread:<id>` (dòng Zalo của tab «Tương tác»).
  const wantsZalo = kenh === "zalo" || /^zalo-\d{1,10}$/.test(hoiThoai ?? "") || /^zalo-thread:\d{1,10}$/.test(tt ?? "")
  if (wantsZalo && channels.includes("zalo")) return "zalo"
  return channels.includes("facebook") ? "facebook" : channels[0]
}

/**
 * Hội thoại Zalo cần mở khi về hộp thư Zalo: `zalo-<id>` / `?tt=zalo-thread:<id>`; số trần chỉ khi `kenh` vắng hoặc `zalo`
 * (`kenh=facebook`, `facebook-<id>` là hội thoại Messenger ⇒ không mở nhầm hội thoại Zalo cùng số).
 */
export function zaloThreadFromUrl(kenh: string | null, hoiThoai: string | null, tt: string | null): number | null {
  const m = /^zalo-(\d{1,10})$/.exec(hoiThoai ?? "") ?? /^zalo-thread:(\d{1,10})$/.exec(tt ?? "") ??
    (kenh === null || kenh === "zalo" ? /^(\d{1,10})$/.exec(hoiThoai ?? "") : null)
  const n = m ? Number(m[1]) : Number.NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}
