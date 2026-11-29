# Roadmap

Trinity aims to cover the whole customer loop in one place: post to bring customers in → one shared inbox → CRM record → follow-up → sell, collect payment, invoice.

How well each channel and connector has been tested is tracked in [docs/integrations/status.md](docs/integrations/status.md).

## Done
- [x] Backend rewritten in Rust: one `trinity` binary and PostgreSQL, no Node backend, no Redis, no Prisma at run time (plan, kept as history: [docs/rust/PLAN.md](docs/rust/PLAN.md))
- [x] Built-in AI control: connect ChatGPT, Claude, Gemini, Cursor or any MCP client and work with the role of the connected user
- [x] CRM: contacts, Kanban pipelines, record codes and `@` links, newsfeed; sales, POS, reports
- [x] Organizations on shared tables with Row Level Security, three roles (owner, admin, member), invitations and an organization switcher ([docs/multi-tenant.md](docs/multi-tenant.md), [docs/thanh-vien.md](docs/thanh-vien.md)); sign-up is off by default
- [x] Passwordless sign-in: email code or link, Google, Cloudflare Turnstile ([docs/dang-nhap-khong-mat-khau.md](docs/dang-nhap-khong-mat-khau.md))
- [x] ~~Payroll, HR (employees, contracts, recruitment), attendance, KPI~~ — removed in #686 to keep Trinity a customer-facing CRM; migration `0034` drops their tables and data, so dump the database before upgrading
- [x] Multi-channel posting to Facebook Pages (Fanpage only since #102), with scheduling, a content calendar, a media library and post stats
- [x] Facebook comment automation: auto-replies, hiding phone numbers, private replies
- [x] Chat links and QR codes that open a conversation, Messenger flows with a Get Started button
- [x] Messenger inbox and broadcasts that respect the 24-hour messaging window
- [x] Zalo Official Account inbox and ZNS notifications (official API)
- [x] Outgoing webhooks
- [x] Manual replies to Facebook comments and an "awaiting reply" view across Messenger, comments and Zalo OA
- [x] ~~Payment requests with bank-transfer QR auto-matched by SePay, and VNPay / MoMo payment links~~ — removed in #106 (data kept as an archive; the online store takes bank transfers with a static VietQR code)
- [x] ~~Sales and accounting connectors: KiotViet, Sapo, WooCommerce, MISA, Shopee, Lazada~~ — removed in #104 (data kept as an archive)
- [x] Polished forms, settings tabs, connection rows, inbox and posting screens
- [x] Online store MVP (off by default): a storefront at `/s/<name>` or a subdomain, three themes, cart, cash on delivery or bank-transfer QR, orders and customers land in the CRM

## In progress
- [ ] Moving the contract tests, e2e suite and the web permission helpers to the three-role model (they still carry pieces of the old permission matrix)
- [ ] iPOS connector (waiting for iPOS to publish its partner API)

## Next
- [ ] Instagram direct messages (after Meta grants the messaging permission)
- [ ] Anonymous, opt-in usage stats (off by default, see [PRIVACY.md](PRIVACY.md))

## Not planned
- TikTok direct messages (no public messaging API in Vietnam)
- X / Twitter (paid API)
- Personal Zalo accounts (no official API)

Have an idea? Post it in [Discussions › Ideas](../../discussions/categories/ideas).
