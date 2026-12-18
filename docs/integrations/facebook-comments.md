# Facebook Page comments, Messenger and the Interactions screen

Crate `server/crates/mod-facebook` (comments, Messenger, webhook) and the combined timeline of interactions.
Connection status per feature: [status.md](status.md). AI tools: [mcp.md](mcp.md#facebook-page--messenger).

Screens: Connections › Facebook Page only connects and configures Pages (plus an "Mở Hộp thư" button and a link to Marketing). Comment rules, message flows, chat links/QR and Messenger broadcasts live in Marketing (`/marketing/tu-dong/binh-luan`, `kich-ban`, `link-chat`, `/marketing/chien-dich/messenger`), usable by every member; old `/connections?muc=facebook&tab=…` links redirect there ([marketing.md](../marketing.md)).

## Webhook: one Meta app, one deployment
A Meta app has **one** callback URL for its Page webhooks. Comments and Messenger messages therefore reach only the deployment that URL
points to. If you run several deployments (production, a demo, a test instance) with the same Meta app, only one of them receives events;
the others see their Pages as connected but never get new comments or messages. Use a separate Meta app per deployment that must receive
events, or accept that the others are send-only.

The callback is `https://<domain>/api/v1/facebook/webhook`; the verify token is `FACEBOOK_WEBHOOK_VERIFY_TOKEN`. Subscribe the app to the
Page fields `feed` (comments) and `messages`.

## Messages the webhook did not deliver
Opening a Messenger conversation reads its latest 20 messages straight from Facebook (at most once a minute per conversation) and stores
the ones newer than the last stored message, exactly as if the webhook had delivered them. Replying (in the inbox or with
`reply_to_customer`) when the stored messages say the standard 24-hour window has closed first asks Facebook the same way, so a customer who wrote
while the webhook pointed elsewhere, or while the Page was switched off, can still be answered. The Page must be connected and switched on.

## Reply window: 24 hours, up to 7 days for staff
- Within 24 hours of the customer's last message: a normal reply (`messaging_type = RESPONSE`).
- 24 hours to 7 days: only a person can reply (inbox, or `reply_to_customer` after the user approves the text). The message is sent with
  `messaging_type = MESSAGE_TAG`, `tag = HUMAN_AGENT`. The inbox reply box shows «Trả lời tay · còn …». Flows, broadcasts and comment
  rules are automatic and keep the 24-hour limit.
- After 7 days the reply box is locked until the customer writes again.
- The HUMAN_AGENT tag needs the **Human Agent** permission approved by Meta (App Review). Until then Facebook refuses these messages and
  the inbox says "Cần Meta duyệt quyền Human Agent". Conversations and AI tools expose `reply_mode` (`standard` | `human_agent` | `closed`).

## Guide for the Page admin
When the person who connects Pages is not an admin of the Page, `POST /api/v1/facebook/pages/:id/admin-guide` (Admin
or Owner, body `{ "recipient"?: string ≤120, "note"?: string ≤500 }`) drafts the instructions: the response has `text` (a
message ready to paste), `steps`, `permissions` (which are required), `manage_url` (the Fanpage screen, only when the public base URL is
set) and `sent: false`. Trinity never sends it: the person forwards the text through their own channel (the web app uses the phone share
sheet, or copies it; the draft is fetched when the guide screen opens so the share sheet can open inside the tap). The Page may be disconnected; unknown id is 404. The AI tool `get_page_admin_guide` returns the same draft. The
admin still needs a Trinity login to press the connect button; Facebook's dialog only lets a Page admin pick the Page.

## Turning a Page off, and reconnecting
Under **Connections › Facebook Page** each Page can be switched off (`is_active = false`): its events are ignored and it is not offered for
posting comments, messages or broadcasts. **Disconnect** also turns the Page off, clears its token and webhook subscription, and keeps the
row, so conversations keep the Page name and the Page is remembered as removed.

**Connecting Facebook again never switches a Page back on.** A new Page is created active; a Page that already exists only gets a fresh
token, name and token status, and keeps whatever `is_active` it had. To use a Page you turned off, switch it on in the list. A Page that was
disconnected has no token any more, so switching it on is refused with "Kết nối lại Facebook để bật lại Page này": connect Facebook again
first (this refreshes the token), then switch the Page on.

One connection covers both receiving and posting. The login asks for the messaging/comment permissions and the posting permissions together
(same Meta app), and the Page also gets its posting channel under Multi-channel posting when `pages_manage_posts` was granted and you can
create content on the Page. Each Page card shows whether posting is connected, removed or not connected. See [social.md](social.md).

## Comment rules
A rule matches incoming comments by keywords (or every comment) on chosen posts or all posts of a Page, and can:
reply publicly (one of several texts, picked at random), send one private reply in Messenger, and hide the comment when it contains a
phone number. Rules are tried in their list order. Results are recorded on the comment.

Independently of rules, every comment is linked to a customer: a matching phone number, then an earlier comment by the same person,
then the Messenger contact; otherwise a new customer is created (with the Page's customer source and default assignee) when the
commenter is known or left a phone number.

- Screen: Tự động › Bình luận → nhắn riêng (`/marketing/tu-dong/binh-luan`, `?luat=` selects a rule). Rules are listed for the working
  Page picked in the sidebar; new rules get that Page (no Page selector). Legacy rules with no Page (every Page) are still listed and keep
  that scope when edited; rules of a Page no longer connected are listed read-only (switch off / delete). The rule editor shows what the
  customer will see (under the post and in the private message) as the text is typed.
- Targeting a specific post needs its post id. For a Page **cover photo** or any photo, the post id is `<page_id>_<photo fbid>`
  (the `fbid` from the photo link), not the photo id alone. Links copied from another Page are rejected rather than guessed.
- **Finding the post from the Page.** In the rule form, the "Only this post" field can also be filled by searching the Page itself,
  including posts made directly on Facebook (not through Trinity): pick the Page in "Apply to Page" (with several Pages and "All Pages"
  the search stays off until one is chosen), type a few words from the post (empty = latest posts), pick a result. The form loads the Page's latest 100 posts once (cached for a few minutes) and filters them as you type, ignoring case and accents, so typing makes no further Facebook calls. Pasting a link and
  choosing a post Trinity published still work. `GET /api/v1/facebook/pages/:id/posts?q=&limit=` (any member; `limit` 1-100, default 20;
  `q` up to 100 characters; wrong values are 400) reads the Page's latest posts with the saved Page token (`published_posts`), at most
  100 of them in a few calls (the number of calls is capped), and filters by `q` on the server ignoring case and Vietnamese accents (Facebook has no text search), so older
  posts are found by pasting their link. Dates are normalised to RFC 3339. Each hit has `id` (`<page_id>_<post_id>`, the rule's post id), the start of the text, date,
  link and a thumbnail. It only reads, and needs no Meta permission beyond the ones requested when connecting (`pages_read_engagement`
  with the Page token). A Page that is disconnected or switched off is 400; missing permission or an expired token is 422 and asks to
  reconnect the Page; any other Facebook error is 502, always with a plain Vietnamese message. No database connection is held during
  the Facebook calls. AI tool: `search_facebook_page_posts`.
- **Matching.** «Trả lời khi» is either «Mọi bình luận» (no keywords: every comment except excluded words) or «Bình luận có từ khoá»
  (at least one keyword required). When no rule matches but the Page/post has active rules, the comment's note says so and names the
  rules ("Bình luận không có từ khoá nào của luật «…»…"), so a rule that was meant for every comment but still carries keywords is easy
  to spot.
- **Image / video attachments.** The file is uploaded from the computer into the media library (`POST /api/v1/social/media`, same
  library as Multi-channel posting, so the organisation needs that feature on) and the rule stores its `key`
  (`public_reply_media`, `private_reply_media` in the rule body: a library key or `null`; the API returns
  `{key,type,content_type,name}` taken from the library, migration `0042`). Facebook fetches the file through a signed public link
  (`/api/v1/social/media-link/:token/:name`, 2 hours, needs `INTEGRATIONS_PUBLIC_BASE_URL` and `JWT_SECRET`):
  - public reply: one **image** (JPG/PNG/WebP/GIF) with the text (`attachment_url`); Facebook comments do not accept video;
  - private reply: one image or video. Facebook allows a **single** private reply per comment (within 7 days), and a message is either
    text or one attachment. Text + file ⇒ the text goes as the private reply and the file waits (`actions.private_reply.media_status =
    pending`); when that person next messages the Page (webhook, within 7 days of the comment) Trinity sends the file with the Send API
    (`RESPONSE`, 24-hour window) exactly once (`sent` / `failed` + `media_error`). Before sending it re-checks that the rule is still
    active, live and carries the same file (otherwise `cancelled`), and waits while the channel is paused or locked; a claim left in
    `sending` for more than 10 minutes is taken again. File only (no text) ⇒ the file itself is the private reply and goes at once.
    Messenger takes URL attachments up to about 25 MB, so larger files are refused when saved.
  - if the public link cannot be built (missing settings), a public reply that has text is still sent as text and the image error is
    recorded separately; saving a rule whose file was later hidden from the library keeps the file as long as it is unchanged.
- AI tools: `list_facebook_comment_rules`, `create_comment_rule`, `update_comment_rule` (preview, then `confirmed_by_user`;
  `public_reply_media_key` / `private_reply_media_key` take a `media_key` from `upload_social_media`),
  `test_comment_rule` (dry run on a sample comment, sends nothing). There is no delete tool; rules are switched off or removed in the UI.
- Keyword-triggered Messenger replies (e.g. send the menu when a customer types «menu») are message flows with the `keyword` trigger
  (`/marketing/tu-dong/kich-ban`), not comment rules.

## Notifications (bell)
A new comment, Messenger message or Zalo OA message creates a bell notification for: the customer's owner, the channel's default
assignee, and the organisation's Admins and Owner. Every comment notifies; messages notify at most once per conversation every
3 minutes. The link opens the conversation (comments open the Interactions screen). Comment notifications include what the rule did ("Luật … đã trả lời").

## Inbox screen (Hộp thư)
`/inbox` shows Facebook only: one list of Messenger conversations and Fanpage comments for the Page picked in the sidebar
(`page_id` of `GET /interactions`; members who cannot list Pages see every Page). Zalo OA threads are no longer a tab: the old
Zalo inbox opens from `/inbox?kenh=zalo` (also `?hoi_thoai=zalo-<id>`, `?tt=zalo-thread:<id>`) or a small «Hộp thư Zalo» link
when the organisation has Zalo OA on.
- filters: Tất cả / Tin nhắn / Bình luận + Chưa trả lời, and search — kept in the URL (`loai` = `tin-nhan` | `binh-luan`, `cho=1`
  (old `chua_tra_loi=1` still read), `q`);
- the open Messenger conversation is `hoi_thoai=<id>` (old `facebook-<id>` / `tt=fb-conv:<id>` still open it); the open comment is
  `tt=fb-comment:<id>` (comment thread, public reply / private reply, link to the post, «Nhắn tiếp trong Messenger»);
- the reply box shows the reply window: time left in the 24 hours, «Trả lời tay» with time left to 7 days, or locked with the reason;
  the list flags conversations with less than 2 hours left;
- paging goes backwards with `before`, which is inclusive on the server (rows sharing the cursor time repeat; the screen dedupes by
  `key`); the cursor also covers sources whose rows were filtered out after the query (e.g. «Chưa trả lời»).

API: `GET /interactions` (message rows also carry `unread_count`, `last_inbound_at`), `GET /interactions/stats`,
`GET /interactions/comments/:id/thread` (with `author`: name, contact, post link). Every member sees them (as the inbox), subject to
the Facebook Page / Zalo OA features. AI tool: `list_interactions` (read; dates given as `YYYY-MM-DD` mean whole days in
Vietnam time).
