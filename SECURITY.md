# Security policy

Trinity holds business data: customers, orders. We take security reports seriously.

## Reporting a vulnerability
- **Do not** open a public issue.
- Use GitHub's **"Report a vulnerability"** button ([Security tab → Report a vulnerability](https://github.com/tanthanhkid/trinity/security/advisories/new)). Reports stay private between you and the maintainers.
- Include steps to reproduce, affected version, and impact.

We aim to acknowledge reports within **3 working days** and to ship a fix for critical issues within **14 days**. We will credit you in the release notes unless you prefer otherwise.

## Supported versions
Security fixes go to the latest release. Trinity Cloud customers are patched automatically.

## Scope notes
- AI assistants act with the role of the user who connected them (owner, admin or member; a tool is never wider than its REST route). Writes run directly within that role (the `crm.write` OAuth scope gates them, and every action is logged under *AI activity*); phone numbers are always masked in what the AI sees; admins can switch on *Require approval for AI changes* to make the assistant only draft changes that a person approves.
- Organizations share tables and are separated by PostgreSQL Row Level Security (`org_id` + a non-owner app role without `BYPASSRLS`, see [docs/multi-tenant.md](docs/multi-tenant.md)). A way to read or write another organization's rows is in scope and critical.
- Client IP (rate limits, logs) is determined once by the edge process (the Rust `trinity serve` process) from the TCP peer and the `TRUSTED_PROXY` setting; client headers such as `X-Forwarded-For`, `X-Real-IP` or `CF-Connecting-IP` are trusted only from the proxy that setting names, and the IP passed between Trinity processes is HMAC-signed (`x-trinity-client-ip`, ±60 s, a bad signature is rejected with 400). A way to make the server accept a client-chosen IP under a correct `TRUSTED_PROXY` is in scope. When the IP cannot be trusted (misconfiguration), rate limits combine a per-peer ceiling with per-email/per-client keys, and admins see a warning banner. Details: [docs/deployment.md](docs/deployment.md#client-ip-trusted_proxy).

## Automated checks
CodeQL, dependency review, OpenSSF Scorecard, secret scanning with push protection and Dependabot run on this repository (see [docs/ci.md](docs/ci.md)). Private vulnerability reporting is enabled.
