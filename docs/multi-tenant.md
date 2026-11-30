# Organizations on shared tables (multi-tenant)

Every Trinity install is multi-organization. All organizations (orgs) live in the same tables in the `public` schema;
each business row carries an `org_id`, and PostgreSQL Row Level Security (RLS) makes a connection see and write only the
rows of the org it is bound to. A self-hosted install simply has one org (org 1). There is no `MULTI_TENANT` switch any
more and no schema per company.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `SIGNUP_ENABLED` | `false` | `true` = show `/register` and accept `POST /api/v1/auth/register`: a sign-up creates a new org with the person as its owner. Off = only invited users (the previous default, since sign-up used to need `MULTI_TENANT=true`). |
| `DATABASE_URL_APP` | — | Optional LOGIN role URL for the app pool (see Database roles). |
| `DB_APP_ROLE` | `trinity_app` | Role the server switches to on every connection (`role` in the startup packet). Must not own the tables, must not be superuser or `BYPASSRLS`. Empty = use the user of `DATABASE_URL` as is (only when that user already is such a role). |
| `DATABASE_URL` / `DIRECT_DATABASE_URL` | — | One URL as before. It must be a direct or session-mode connection (the org lives in a session setting), a transaction-mode pooler URL is refused. |

Retired and ignored with a warning: `MULTI_TENANT`, `DEFAULT_COMPANY_NAME` (org 1 takes its name from the `company_name`
setting), `TENANT_DATABASE_URL`, `TENANT_MIGRATE_CONCURRENCY`, `TENANT_MAX_CLIENTS`, `TENANT_CONNECTION_LIMIT`.

## Data model

Global tables (one row for the whole install):

| Table | Content | RLS |
|---|---|---|
| `orgs` | id, name, logo_url, plan (legacy column, no longer read: the effective plan comes from `user_plans` / `settings.org_plan`), features, status (`active`/`suspended`), channel lock (`channels_locked`, reason, time) | yes: an org connection sees its own row, a platform connection all |
| `org_members` | (org_id, user_id) primary key, role `owner`/`admin`/`member`, status (`active`/`locked`), removed_at, team_id, joined_at, last_used_at; exactly one owner per org (partial unique index), the owner is always active | yes: own org / platform |
| `org_invitations` | org_id, email, role (`admin`/`member`), token_hash, invited_by, expires_at, accepted_at, revoked_at | yes: own org / platform |
| `org_routes` | (kind, external_id) → org_id: Facebook Page, Zalo OA, open OAuth `state`, store slug | yes: own org / platform |
| `users` | one account per email for the whole install (email unique globally) | yes: a user is visible to an org only while a member of it; platform sees all |
| `user_identities` | Google `sub` → user | no |
| `login_challenges` | email login codes/links; `org_id` remembers which org the link opens | no |
| `oauth_clients` | MCP client registry (registration happens before anyone signs in) | no |

Every other table (contacts, deals, settings, teams, kanban, POS, Facebook/Zalo data, API keys, OAuth
codes and tokens, sessions, …) is a per-org table:

- `org_id bigint NOT NULL REFERENCES orgs(id) DEFAULT current_setting('app.org_id')::bigint` — existing `INSERT`s that do
  not name `org_id` get the org of the session.
- `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy `org_id = current_setting('app.org_id')::bigint` for `USING` and
  `WITH CHECK`. Without `app.org_id` the cast fails: a query that forgot to choose an org errors instead of reading or
  writing another org's rows.
- Business keys are unique per org: `settings (org_id, key)`, codes of contacts/deals/cards/custom records, team
  names, setting options, POS areas/orders, product codes, store orders, the POS shop settings (one row per org), and the
  external ids of channels (Page id, PSID conversations, message `mid`, comment id, lead id, Zalo OA and thread, social
  account), so an org that reconnects a Page another org used before does not collide with that org's invisible rows.
  Keys made only of random secrets (token hashes, session ids) or of ids of a parent row already in the org stay global. The `KH001`/`DL001`/`CV001` numbering is per
  org (`org_counters`).
- List indexes lead with `org_id` (`<table>_org_id_idx (org_id, id)` on every table, `(org_id, created_at)` on the main
  lists).
- API keys, OAuth codes/tokens and invitations are looked up by hash on a platform connection to find their org, so their
  policy also lets a platform connection see all rows; an org connection sees only its own.

Roles: `org_members.role` (`owner`/`admin`/`member`) is the only permission source, and per-org user state lives on the
membership (`status`, `removed_at`, `team_id`; migration `0036`). The view `org_users` gives the users of the session's org
with that state. Routes declare the minimum role; see [thanh-vien.md](thanh-vien.md).

## How a request reaches its org

- `Db::tenant(org)` checks the org is active and the database is migrated, then every connection it hands out sets
  `app.org_id` (session level). Returning a connection to the pool runs `ROLLBACK` (if needed), `RESET ALL`,
  `DISCARD TEMP`, `UNLISTEN *` and `pg_advisory_unlock_all()`: `RESET ALL` clears `app.org_id`, the role and
  `search_path=public` come from the startup packet and stay.
- `Db::platform()` sets `app.platform = on` instead: login, webhook routing, invitation/API-key/OAuth-token lookups by hash,
  jobs listing orgs. It reads the global tables of every org; per-org tables still fail because there is no org.
- Signed-in requests: the JWT carries `org_id` (tokens issued before carry `cid`; neither = org 1, so existing sessions of
  org 1 keep working). On every request the guard reads the account and the membership in that org (role, status,
  removed_at): a removed or locked member gets 401 at once. `POST /orgs/:id/switch` issues a token for another org the user
  belongs to.
- Login (password, email code, Google): the account is global; the user enters the org they used last
  (`org_members.last_used_at`), updated at every login. Google first looks the identity up by `sub`, then by email.
- API keys, MCP authorization codes and tokens, invitation links and email login links carry no org prefix any more: the
  org is the `org_id` of the row found by the hash. Old `cN.`-prefixed secrets still work (the hash covers the whole
  string).
- Facebook / Zalo webhooks: routed through `org_routes`; a Page or OA belongs to one org (a trigger on `facebook_pages` /
  `zalo_oa_connections` keeps the routes in sync and refuses a second org: `TRINITY_ROUTE_TAKEN`).
- A Facebook Page moves to the org of whoever connects it last (the OAuth login proves they administer the Page). In one
  transaction under an advisory lock on the `page_id` (`mod_facebook::pages::take_over_page`, used by both the Facebook
  Page callback and the posting-channel callback): `org_routes` points to the new org (webhooks follow), the old org's
  `facebook_pages` row is switched off and its token wiped (the Graph subscription is NOT removed: same app, the new org
  needs it), its posting channel becomes `disabled` with queued targets and scheduled broadcasts cancelled, and its owners and
  admins get an in-app notification plus an `audit_logs` row (`transfer_out`). Old data (conversations, contacts, comments,
  post history) stays in the old org. The new org gets `transfer_in` audit and a notification. Org names are shown to
  the other side only when the connecting user is also owner/admin there. The DB trigger stays the hard guard for a second org.
- Public links Trinity hands out (inbound webhooks, store, chat links) keep the `?cid=<org>` hint for orgs other than 1. The
  hint only picks the org; the token, slug or signature must still match inside it.
- Background jobs (`trinity-jobs`) iterate the active orgs (`orgs.status = 'active'`) and run each org on its own tenant
  connection; one failing org is logged and does not stop the others.
- In-memory caches, rate limits and socket rooms are keyed by org (org 1 keeps its old keys). New uploaded files go under
  `org_<id>/` (product images, avatars, social media); older paths (`products/…`, `c<id>/…`, `social/…`) stay readable.

## Database roles (operations)

`trinity migrate` runs as the user of `DATABASE_URL` (the table owner). After the migrations it:

1. copies any old per-company schema `c_N` into the shared tables with `org_id = N` (see below);
2. creates `DB_APP_ROLE` if missing (`NOLOGIN NOINHERIT`, not superuser, not `BYPASSRLS`), grants it to the migrating user
   so that user may `SET ROLE` to it, and grants `SELECT, INSERT, UPDATE, DELETE` on every table plus sequence and function
   use (no `TRUNCATE`: it bypasses RLS). It refuses an existing role that is superuser or `BYPASSRLS`.

`trinity serve` (and `seed`, `channel-lock`) connect with the same URL but open every pooled session as `DB_APP_ROLE`, and
refuse to start when the role is missing or the session would bypass RLS. Boot-time DDL (job queue and export tables in the
`platform` schema) uses a small separate pool as the URL user. The migrating user therefore needs `CREATEROLE` (or be
superuser, as in the default Docker setup). On a managed database without it, create the role once by hand:

```sql
CREATE ROLE trinity_app NOLOGIN NOINHERIT;
GRANT trinity_app TO <user of DATABASE_URL>;
```

then run `trinity migrate` (it grants the privileges). A future data fix that must touch several orgs at once runs as the
owner with `SET app.org_id` per org (or, for a superuser / `BYPASSRLS` owner, without RLS).

**Recommended owner setup.** The server's startup check only tests the *app* session (it must not bypass RLS); the owner in
`DATABASE_URL` is free to. Because every table uses `FORCE ROW LEVEL SECURITY`, a plain (non-superuser) owner sees no rows
without `app.org_id`, so whole-database tools fail for it. Give the owner `BYPASSRLS` (the Docker default user is superuser,
which already bypasses):

```sql
ALTER ROLE <owner of the tables> BYPASSRLS;   -- run as a superuser once
```

**Backups.** `pg_dump` turns row security off and stops with "query would be affected by row-level security policy" when the
dumping role is subject to RLS. Dump as a superuser or as a role with `BYPASSRLS` (the owner above), never as `trinity_app`:
`pg_dump "$DATABASE_URL" -Fc --no-owner > trinity.dump`. Restore as the owner, then run `trinity migrate` (re-grants the app
role).

**Separate login role for the app (optional, stronger).** By default the app pool uses the owner's login and switches role in
the startup packet; SQL injected into the app could still run `RESET ROLE` and act as the owner. To close that, create a LOGIN
role that is not the owner and has no `BYPASSRLS`, and give its URL in `DATABASE_URL_APP` (keep `DATABASE_URL` = owner for
`migrate` and boot DDL):

```sql
CREATE ROLE trinity_web LOGIN PASSWORD '<secret>' NOSUPERUSER NOBYPASSRLS;
```

With `DATABASE_URL_APP` set, the app pool connects as that role and does not `SET ROLE` (unless `DB_APP_ROLE` is also set),
and `trinity migrate` grants the table privileges to it. The startup check still refuses a role that would bypass RLS.

**Data checks.** `trinity check-invariants` (trinity-ops) checks `public` once per org on an app connection bound to that org
(RLS applies, no `BYPASSRLS` needed); org 1 keeps the label `public`, other orgs are reported as `public#org<id>`.

## Upgrading an existing install

Checklist, in this order (the default Docker setup, where the database user is a superuser, needs only steps 1, 2, 5 and 6):

1. **Dump the database** as a superuser or a `BYPASSRLS` role: `pg_dump "$DATABASE_URL" -Fc --no-owner > before.dump`. A rollback
   does not undo migrations, so this dump is the way back. It also holds the only copy of payroll, HR and attendance data: migration
   `0034_bo_luong_nhan_su_cham_cong` (same upgrade, #686) drops those tables.
2. **Stop the server** (`trinity serve`, every process on that database). Migration `0035` rewrites keys and policies of every
   business table and must not race with live requests.
3. **Only when the table owner (the user of `DATABASE_URL`) is not a superuser** (managed databases, a dedicated `trinity` role),
   run once as a superuser, before migrating. PostgreSQL 15 and later (the 16 supported) need the owner to be allowed to set the
   two custom parameters, because migration `0035` creates functions that carry `SET app.platform`; without the grant
   `trinity migrate` fails with `permission denied to set parameter "app.platform"`:

   ```sql
   GRANT SET ON PARAMETER app.platform, app.org_id TO <owner>;
   CREATE ROLE trinity_app NOLOGIN NOINHERIT NOBYPASSRLS;           -- skip if it exists, or if the owner has CREATEROLE
   GRANT trinity_app TO <owner> WITH SET TRUE;                      -- lets the owner `SET ROLE trinity_app`
   ALTER ROLE <owner> BYPASSRLS;                                    -- pg_dump and `check-invariants` need it (forced RLS)
   ```
4. Deploy the new binary or image and run `trinity migrate` (the Docker compose file does this as the one-shot step). If you
   cannot give the owner `CREATEROLE`, the role from step 3 must already exist; migrate then grants it the table privileges.
5. Start `trinity serve`, sign in as an admin, check the screens and the health endpoint. Run `trinity check-invariants` and
   compare row counts per table with the dump if the install used old per-company schemas (below).
6. Keep `before.dump` until the new version has run for a few days.

Migration `0035_org_bang_chung_rls` runs in one transaction:

1. creates org 1 from the current company (`company_name`, `logo_url`, `org_plan`, `org_features` settings; companies of an
   old `platform.companies` keep their id);
2. adds `org_id` (= 1 for every existing row) to every business table, rewrites the business unique keys per org, adds RLS;
3. makes every existing user a member of org 1 (owner / admin / member as above);
4. renames `user_invitations` to `org_invitations` (pending invitations keep working) and fills `org_routes` from the
   connected Pages/OAs and the store slug;
5. drops the old `platform.companies`, `platform.company_logins`, `platform.company_routes` and their sync triggers.

Old schemas `c_N` (installs that used `MULTI_TENANT=true`) are then copied by `trinity migrate`: users are matched by email
(new ones created), ids of every table get an offset so they do not collide, declared foreign keys and user columns follow
the new ids, codes/counters and Page/OA routes are carried over, and the schema is renamed `legacy_c_N` (nothing is deleted).
Ids stored inside JSON values are not rewritten. This copy needs a superuser and requires the schema to be at migration
`0034` (migrate it with the previous release first). Afterwards check the row counts per table.

Signing in again is not required: tokens without `org_id` belong to org 1.

## Inviting staff

See [thanh-vien.md](thanh-vien.md): invitations (`/org/invitations`, several emails at once, mailed through the SMTP mailer)
record their org and role; accepting needs proof of the invited email (signed in with that account, or the 6-digit code
mailed to it). An account that already belongs to another org becomes a member of both.

## Channel abuse protection

Every org shares one Meta app (and Zalo / Google apps). An org that spams can get the whole app restricted, so outbound
channels are limited per org — every org, org 1 included.

**Plan limits** (one table in code: `trinity_db::plans::Plan::limits`, counted per org in `channel_usage`, atomically). The plan
that applies to an org is its *effective plan*: the per-org override (`settings.org_plan`, set by the platform admin) if there is
one, otherwise the owner's plan (`user_plans`, see [goi-dich-vu.md](goi-dich-vu.md) and [chinh-sach-goi.md](chinh-sach-goi.md)).
`mac_dinh` or a missing row means "no override"; org 1 with no row keeps `custom` (limits of Enterprise). With
`PLAN_LIMITS_ENABLED=false` channels still use the Enterprise row. The plan is cached for at most 30 seconds.

| Plan | Bulk messages / day | Recipients / campaign | Posts / day | Auto comment replies / hour |
|---|---|---|---|---|
| `free` | 50 | 50 | 3 | 20 |
| `pro` | 1000 | 1000 | 40 | 200 |
| `enterprise`, `custom` (still capped) | 5000 | 2000 | 200 | 1000 |

"Bulk messages" = Messenger broadcast recipients and Zalo ZNS sends; "posts" = post targets created or scheduled (one per
channel); days are Vietnam days. Over a limit the action is refused with a plain Vietnamese message (HTTP 429, code
`channel_quota`), a warning is logged and a `limit_exceeded` event recorded.

**Graph API error tracking.** Every outgoing Graph call reports its outcome per org (in memory, last 60 minutes). Counted
as blocks: #368 (policy/spam), #551, #17 and #32. Past the threshold — two #368, or at least 10 blocks and 30% of at least
20 sends — the org's bulk and automatic sending pauses for `CHANNEL_GUARD_PAUSE_HOURS` (default 6). A pause only holds work;
it is stored in the org's `channel_events`. App-wide limits (#4, #613, HTTP 429) back off automatic sending for every org for
`CHANNEL_GUARD_APP_BACKOFF_MIN` minutes.

**Channel lock (platform owner).** `orgs.channels_locked` (+ reason, time) blocks every outbound send of an org; receiving
keeps working. Read at most 10 seconds stale.

```bash
DATABASE_URL=... trinity channel-lock list
DATABASE_URL=... trinity channel-lock lock 7 "reported spam"
DATABASE_URL=... trinity channel-lock unlock 7
DATABASE_URL=... trinity channel-lock resume 7
```

`GET /settings/channel-guard`, `GET /settings/channel-guard/alerts` and the MCP tool `get_channel_limits` show limits,
usage, lock/pause state and recent events.

## Known limits

- Foreign keys are checked by PostgreSQL without RLS, so a guessed id of another org in a foreign-key column would pass the
  constraint (it stays invisible through RLS). Handlers read the referenced row through their own org before writing it.
- `pinned_menu_keys` and the profile (name, phone, avatar) are per account, shared by every org of the user. Email and
  password of another person can only be changed by an org admin when that account belongs to no other org.
- Superusers and the table owner without `FORCE` bypass RLS; the server never runs as them (see Database roles).

## Tests

- `server/crates/trinity-db/tests/org_isolation.rs` (real Postgres, a fresh database per case): two orgs with identical
  data only see their own rows without any `WHERE org_id`; inserts get the session org; writing another org's `org_id` is
  refused; guessed ids read/update/delete nothing; per-org codes; a connection without `app.org_id` errors (also after the
  pooled connection served another org); the app role cannot `TRUNCATE`; users visible by membership, one account in two
  orgs, last-used org; one Page per org and route release; jobs list active orgs and the gate refuses suspended/unknown
  orgs; the server refuses a session that would bypass RLS; every table has RLS; copying an old `c_N` schema.
- `server/crates/trinity-jobs/tests/scheduler.rs`: jobs run once per active org with cursors and budgets.
- `server/crates/mod-channel-guard/tests/guard_pg.rs`, `mod-store/tests/store_pg.rs`, `mod-auth/tests/invitations.rs`,
  `mod-mcp/tests/mcp_pg.rs`, `trinity-integrations/tests/inbound_pg.rs`: per-org limits, store slugs, invitations into the
  right org, MCP tokens, inbound webhooks across two orgs.
- `trinity_db::testing` builds these databases (`TestDatabase`) and gives tests an app-role connection bound to an org.
