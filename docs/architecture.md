# Architecture

```
browser ──► trinity (Rust, :3000) ──► PostgreSQL (db: trinity)
              ├─ static web app (Next.js export, WEB_DIR)
              ├─ /api/v1/*, /uploads, /.well-known/*
              └─ /notif-ws (WebSocket), scheduler and queue worker
```

One process, one binary, one port. PostgreSQL 16 is the only runtime dependency: no Node backend, no Redis, no Prisma at
run time, no separate migrate container. TLS is terminated by Cloudflare or a reverse proxy in front.

## Repository layout

| Path | What it is |
|---|---|
| `server/` | The backend: a Cargo workspace producing the `trinity` binary. Details below and in [../server/README.md](../server/README.md). |
| `server/prisma/migrations/` | SQL migrations (the history started under Prisma; no Prisma tooling is used), embedded in the binary and applied by `trinity migrate`. |
| `server/contracts/` | The frozen HTTP contract: `openapi.json`, `routes.json`, `rbac.json` (roles, plans and feature switches), `mcp/tools.json`, golden responses. `schema.sql` is a historical snapshot from before #371 and is not regenerated; the migrations are the source of truth. |
| `apps/web` | The web UI: Next.js 16, built with `build:export` into a static site that `trinity` serves (`WEB_DIR`). |
| `packages/rbac` | TypeScript view of `server/contracts/rbac.json` (roles, plans, feature switches, industry presets), imported by the web app. The old permission vocabulary (`catalog.ts`) is still in the package but deprecated. |
| `tests/contract` | Contract tests: the same requests against a running server, compared with the golden responses. |
| `tests/mcp-e2e`, `tests/load` | End-to-end script for the MCP/OAuth flow; load and performance scripts. |
| `deploy/` | Deployment samples (Cloudflare Tunnel, ownership file used by the migration runbooks). |
| `docs/rust/` | Plan, decisions and reviews of the Rust rewrite. |

## Key design points

- **One process, many modules.** Each domain is a `mod-*` crate; they are linked into one binary and call each other as
  ordinary functions, not over HTTP.
- **Three roles per organization.** Every route declares the minimum role (`public`, `member`, `admin`, `owner` or `internal`) in its
  `RouteSpec`; `trinity check-routes` compares the declared routes with the frozen `server/contracts/routes.json`. Everyone in an org sees
  all of its business data; there is no permission matrix and no data scope. See [thanh-vien.md](thanh-vien.md).
- **AI is bring-your-own.** Trinity does not call an AI vendor with a server-side key. Assistants connect through the
  MCP server (`/api/v1/mcp`, OAuth 2.1 + PKCE) and act with the role of the connected user (each tool declares member or admin access, never wider than its REST route); writes execute right away within
  that role (the `crm.write` OAuth scope gates them). An admin setting, *Require approval for AI changes*
  (default off), switches to the draft-then-approve flow where writes are *proposals* a human approves.
- **Multi-organization, always.** Every org (organization) shares the same tables; business rows carry `org_id` and
  PostgreSQL Row Level Security limits every connection to the org in its `app.org_id` session setting (fail-closed when it
  is missing). The server runs as a non-owner role without `BYPASSRLS`. A self-hosted install is simply org 1; with
  `SIGNUP_ENABLED` every sign-up creates an org. See [multi-tenant.md](multi-tenant.md).
- **Feature flags default to OFF** for anything that reaches outside the system: webhooks, MCP.
- **Storage drivers**: local disk (default), S3/MinIO (`server/crates/trinity-storage`).

## Databases

- `trinity` — one PostgreSQL database. The schema lives in `server/prisma/migrations/` (a baseline migration plus additive follow-ups,
  with raw SQL for code generation triggers and partial indexes); there is no ORM schema file, the Rust structs follow the
  migrations. `trinity migrate` records applied migrations in `_prisma_migrations` (kept for compatibility with installs
  that were created by the Node version; checksums are unchanged).

## The Rust workspace (`server/`)

The backend was rewritten in Rust (plan: [rust/PLAN.md](rust/PLAN.md), decisions: [rust/DECISIONS.md](rust/DECISIONS.md)); the
database schema, the HTTP contract (`server/contracts/`) and the behaviour stayed the same. One Cargo workspace; many small
crates so that they compile in parallel and each change touches few of them.

| Crates | Role |
|---|---|
| `trinity-bin` | The `trinity` binary: `serve`, `migrate`, `seed`, `check-config`, `check-routes`, `check-invariants`, `channel-lock`, `healthcheck`. `serve.rs` assembles the server. |
| `trinity-kernel`, `trinity-db`, `trinity-auth`, `trinity-rbac` | Configuration, errors, Vietnam-time helpers; pool, org binding (`app.org_id` + RLS, app role), embedded migrations; JWT, sessions, API keys; roles, membership, plans and feature catalog. |
| `trinity-http`, `trinity-realtime`, `trinity-jobs`, `trinity-storage`, `trinity-docgen`, `trinity-obs`, `trinity-ops` | Router and edge layer (client IP by `TRUSTED_PROXY`, CORS, body limits, TLS, static web); `/notif-ws`; scheduler and queue worker on Postgres only; local disk or S3 storage; xlsx/pdf/image generation; logs, Sentry, product events; operational checks. |
| `mod-*` (one per domain) | Routes and logic of one module (`mod-users`, `mod-contacts`, `mod-teams`, `mod-pos`, `mod-mcp`, …). Each declares its routes (`RouteSpec`). |

What this design gives:

- **One process, one binary** with the migrations embedded; shared state goes through Postgres `LISTEN/NOTIFY`
  ([sync-notify.md](sync-notify.md)).
- **Orgs share tables, isolated by RLS** on one shared pool: each connection sets `app.org_id`, so memory and the number
  of schemas stay flat as the number of orgs grows ([multi-tenant.md](multi-tenant.md)).
- **TLS is terminated by Cloudflare or a reverse proxy**; the binary never requests certificates (optional
  `TLS_MODE=files` for an origin certificate).

Running it: [getting-started.md](getting-started.md) (Docker, or Rust + Postgres on a laptop), [deployment.md](deployment.md).
Moving an install made with the older Node images: [upgrade-from-node.md](upgrade-from-node.md). Measured resource use against
the targets: [rust/PLAN.md](rust/PLAN.md) section 9.
