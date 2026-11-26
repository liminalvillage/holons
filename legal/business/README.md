# Business edition: legal and compliance drafts

> **DRAFT — requires review by qualified counsel before use.**

Drafts for selling the hosted "Business edition" of Holons to organizations
(first target: EU cooperatives and self-managed organizations of 10-200
people). Provider: **Rigenerativa SRL** (admin@rigenerativa.it). Nothing here
is legal advice or an executed agreement.

| File | Purpose |
| --- | --- |
| [`terms-of-service.md`](./terms-of-service.md) | SaaS Terms of Service |
| [`privacy-policy.md`](./privacy-policy.md) | Privacy Policy (Rigenerativa as controller of its own data and processor of Customer data) |
| [`data-processing-agreement.md`](./data-processing-agreement.md) | GDPR Art. 28 DPA with SCC references |
| [`subprocessors.md`](./subprocessors.md) | Subprocessor list, derived from the code |
| [`security-overview.md`](./security-overview.md) | Honest security statement of current state |
| [`sla-pilot.md`](./sla-pilot.md) | SLA-lite for pilots |
| [`pilot-order-form.md`](./pilot-order-form.md) | Pilot order form template |
| [`cla-outreach.md`](./cla-outreach.md) | Retroactive CLA outreach to pre-CLA external authors |

## Conventions

- `[PLACEHOLDER]` marks a value to complete (company data, prices, governing
  court). `[COUNSEL]` marks a point for the lawyer. `[[DEPENDS: KEY]]` marks a
  statement that is only true once the named engineering workstream ships. Do
  not send a document to a customer while a `DEPENDS` marker is still open
  unless counsel has rewritten it as a roadmap statement.
- Dependency keys used across the documents:
  - **ISOLATION** - per-tenant authenticated relay, sealed-by-default lenses,
    metadata tags kept off public relays (audit blocker 1).
  - **IDENTITY** - email/OIDC sign-in, KMS-held custodial keys, session
    revocation, offboarding (blockers 2-3).
  - **ERASURE** - crypto-shredding with per-subject keys and content-free
    tombstones (blocker 4). **Not implemented today.**
  - **OPS** - encrypted off-site backups with a restore drill, monitoring,
    status page (blocker 6).
  - **EDITION** - the Business-edition flag that disables public federation,
    on-chain features and Telegram by default.
- Facts were derived from the repository on branch `business-legal` (see
  `subprocessors.md` for the basis). Hosting locations and vendor contract
  terms are **unverified** and marked as such.
