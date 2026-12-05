# Marketing hub

One menu item, **Marketing** (sidebar group *Chăm sóc*, badge "Mới"), gathers every marketing tool: social posting (formerly
*Đăng đa kênh*), the Facebook Page automations and broadcasts (formerly tabs of Connections › Facebook Page) and Zalo ZNS (formerly
on Connections › Zalo OA). Connections keeps only connecting and configuring channels.

The item shows when at least one of the organization features `social_posting`, `facebook_page`, `zalo_oa` is on; each sub-page also
hides when its own feature is off.

## Who can do what

Members use every marketing tool (posting, drafts, library, comment rules, message flows, chat links/QR, Messenger broadcasts, ZNS,
reports). Connecting, disconnecting or reconfiguring a channel stays admin-only (Connections). Inside Marketing the channel pickers
list only connected channels; with none, admins get a button to Connections and members a note asking an admin to connect one.

## Screens

Hub home `/marketing`:

- Hero "Tuần này": connected channels (Facebook Pages, Zalo OA, posting channels) and three numbers for this week (Monday 00:00 to
  the next Monday, Vietnam time): posts scheduled, new customers from Pages, broadcasts running.
- *Việc cần làm*: failed posts this week, posting channels that need re-linking, Zalo OA needing reconnect, Pages without a comment
  rule, comment rules still in test mode, drafts waiting.
- *Chiến dịch đang chạy*: Messenger broadcasts sending or scheduled, and those finished this week.
- *Tự động đang bật*: active comment rules, message flows, chat links (with open count).
- The month posting calendar (desktop) or the next scheduled posts (phone).

Everything comes from real API data; empty states say so (no placeholder numbers).

Sub-pages, each with its own URL (static export: one `page.tsx` per folder, so the browser Back button returns to the previous one):

| Group | Page | URL |
|---|---|---|
| Nội dung | Lịch & bài đăng: calendar + recurring posts | `/marketing/noi-dung/lich` |
| | Posts list (`?post=` highlights one) | `/marketing/noi-dung/bai-dang` |
| | Composer (`?draft=` opens a draft, `?at=` presets the time) | `/marketing/noi-dung/soan` |
| | Posting channels (OAuth result `?social=`) | `/marketing/noi-dung/kenh` |
| | Drafts (`?draft=`) | `/marketing/noi-dung/nhap` |
| | Library and snippets (`?media=`) | `/marketing/noi-dung/thu-vien` |
| Tự động | Comment replies (`?luat=` selects one rule) | `/marketing/tu-dong/binh-luan` |
| | Message flows (`?kich-ban=`; a flow of another Page switches the working Page) | `/marketing/tu-dong/kich-ban` |
| | Chat links and QR (`?link=`) — one way to start a flow, shown under the "Kịch bản nhắn tin" tab | `/marketing/tu-dong/link-chat` |
| | Template library (`?loai=bl\|kb\|ld` filters by kind, `?mau=<id>` opens a template) | `/marketing/tu-dong/mau` |
| Chiến dịch | Messenger broadcasts (`?luot=`) | `/marketing/chien-dich/messenger` |
| | ZNS | `/marketing/chien-dich/zns` |
| Hiệu quả | New customers by channel and Page (week / month) | `/marketing/hieu-qua/khach` |
| | Post statistics | `/marketing/hieu-qua/bai-dang` |

Desktop (≥ 1024px): left column with the four groups. Phone: four group chips, then the items of the chosen group as a scrolling row;
"Bài mới" sits in a bottom action bar (`MobileActionBar`) on the home and Nội dung pages below 640px, and in the header from 640px up
(a floating button used to cover the first row of "Việc cần làm", #698).

## Old links

| Old | New |
|---|---|
| `/social` | `/marketing` |
| `/social?tab=compose` · `calendar` · `posts&post=N` · `drafts&draft=N` · `library&media=N` · `stats` | the matching page above, highlight parameter kept |
| `/social?tab=channels&social=…` (the social OAuth callback still redirects here) | `/marketing/noi-dung/kenh?social=…` |
| `/connections?muc=facebook&tab=binh-luan` (or `xem=`) | `/marketing/tu-dong/binh-luan` |
| `…&tab=link-chat&link=N` · `kich-ban&kich-ban=N` · `gui-hang-loat&luot=N` | link-chat · kich-ban · messenger, parameter kept |
| `/connections?muc=zalo-oa&tab=zns` | `/marketing/chien-dich/zns` |

The redirects run in the browser (`marketing-nav.ts`: `legacySocialHref`, `legacyFacebookHref`, `legacyZaloHref`). Links the server
produces (AI tool `manage_url`/`edit_url`/`preview_url`/`url`, dashboard channel `href`) point to the new URLs.

## API

`GET /api/v1/reports/marketing-summary?period=week|month` (member; default `week`, anything else 400). Numbers for the whole
organization:

- `posts_scheduled` (posts whose scheduled time is in the period, not cancelled), `posts_failed` (failed or partial in the period),
  `drafts` (unpublished), `broadcasts_running` (sending or scheduled);
- `new_contacts`, `new_contacts_from_pages`, `by_source: [{ channel, page_id, name, count }]` grouped by `contacts.source_channel`
  and `source_page_id` ([customer-sources.md](customer-sources.md)); `channel` is `facebook` (with the Page), `zalo_oa` or `other`
  (typed in, webhook, other sources);
- `automations: { comment_rules, comment_rules_test, flows, chat_links, chat_link_clicks }`, `pages_without_rules`;
- `period`, `from`, `to` (ISO, the period bounds).

The AI tool `get_marketing_summary` (read-only, `period`) returns the same data. All other screens reuse the existing endpoints
(`/social/*`, `/facebook/*`, `/zalo-oa/zns`); no endpoint changed.

Code: `apps/web/src/app/(dashboard)/marketing/` (pages; `_components/marketing-nav.ts` routes and redirects, `marketing-shell.tsx`,
`marketing-hub.tsx`, `content-pages.tsx`, `tool-pages.tsx`, `social/` the posting components), `server/crates/mod-reports/src/marketing.rs`.

## Tự động (12/2026 design)

Comment rules, message flows and chat links follow the **working Page picked in the sidebar**; the screens have no Page selector.
Legacy rules with no Page ("every Page") stay listed and keep their scope when edited. Rules and flows of a Page that is no longer
connected are listed read-only so they can be switched off or deleted.

Template library: 12 templates using only what the server supports (comment rules: keywords, public replies, one text-only private
reply, hide comments with a phone number; flows: keyword or first-message trigger, messages, buttons, ask phone/email/note, wait ≤ 23 h;
posts: drafts). "Dùng mẫu này" creates the item with the existing API — a comment rule in test mode, a flow switched off, or three post
drafts (never published) — then opens it; the toast's undo deletes exactly what was created. Nothing is created from URL parameters.

Flow "Chạy thử từ đầu" plays the flow inside the phone frame in the browser from the flow definition; it sends nothing.

