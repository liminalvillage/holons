# Holons Business: Security overview

> **DRAFT — requires review by qualified counsel before use.**

This is a statement of the **current** security position of the Holons
platform, derived from the repository and an internal commercial-readiness
audit. It is written to be given to a customer's security reviewer. It does
not claim certifications. Items in "Known gaps" are not yet addressed; each
points to the workstream that will close it (see [README](./README.md)).

## What exists today

- **Signed records.** Data is stored as Nostr events (kind 30078 plus standard
  kinds) signed by user or operator keys, giving integrity and attribution.
  An append-only protocol log (kind 1808) records governance decisions.
- **Authority-based read enforcement.** Reads are filtered by authority rules
  (the members log anchors who may read). Unknown and hex-grid (h3) holons are
  open by design.
- **Private lenses.** Content can be NIP-44 sealed, with per-lens and per-item
  key grants delivered by NIP-17 direct messages. Sealed events still expose
  their tags (holon, lens, item id, time) in the clear.
- **Capability table.** A single table gates sensitive actions such as
  federation records, vault, and guarded settings (admin-only).
- **Transport.** TLS for web, `wss://` for relays.
- **Secrets handling.** Secrets live in environment variables, `.env` is
  gitignored, and the repository policy is to rotate rather than delete exposed
  secrets.
- **Vulnerability reporting.** `SECURITY.md` defines a private channel
  (we@holons.io), 3-business-day acknowledgement, 10-day triage.
- **Local-first resilience.** Event-sourced local store with outbox and
  per-field clocks, so clients keep working through relay outages.

## Hosting tiers (draft note, needs counsel)

A Business tenant runs on one of two tiers. The customer must be told which,
and what each exposes:

- **Private relay (default).** The tenant's own members-only relay (NIP-42
  login, membership-gated). Record content is NIP-44 sealed. Metadata is
  visible to the relay operator and the tenant's members, not to the public.
- **Shared relay.** The tenant uses the public community relays. Record
  content is NIP-44 sealed under the tenant's holon key and members sign
  through the tenant's NIP-46 signer, so the relay never holds content or
  user keys. **Metadata is public to anyone who can reach the relay**: which
  holon and lens a record belongs to, its id, the signing public keys and
  timestamps, the member roster and roles, member profiles, governance logs,
  group names and traffic patterns. It also includes the organization record
  and team tree (names, descriptions, leads), a public registry entry (name
  and purpose) for the organization and each team, the key and chosen name of
  each person who redeemed an invite, and fund allocation logs. Federation and public projections are
  off unless the tenant enables them. Offboarding revokes the person's
  signing key at the signer; it does not erase what they already read or the
  ciphertext on the relay. `[[VERIFY: wording with counsel; the Terms of
  Service and DPA must carry the same statement, and the shared relays'
  operator and hosting country are listed in subprocessors.md]]`

## Known gaps (do not represent otherwise)

| Gap | Effect | Closes with |
| --- | --- | --- |
| No tenant isolation: shared relays, namespace-only separation, public tags | Confidentiality cannot be promised to a tenant | `[[DEPENDS: ISOLATION]]`; the private tier closes it at the relay, the shared tier only for content (metadata stays public) |
| Per-user keys derived from one server secret with a frozen derivation; no rotation | Leak of the secret impersonates every derived user | `[[DEPENDS: IDENTITY]]` (KMS, rotation) |
| 30-day sliding sessions, no denylist, no SCIM, no managed offboarding | A departed employee's access is not reliably cut off | `[[DEPENDS: IDENTITY]]` |
| Two application roles (admin, member) | No least-privilege roles | RBAC workstream |
| No crypto-shredding; tombstones keep full data; append-only logs | GDPR Art. 17 cannot be fully honoured | `[[DEPENDS: ERASURE]]` |
| No evidenced scheduled encrypted backups, restore drill or DR; a past data loss (relay-side storage loss, mid-2026) required manual re-signing | No RPO/RTO can be promised | `[[DEPENDS: OPS]]` |
| No error monitoring, alerting, uptime probes, audit-log export | Incidents may be found by users first | `[[DEPENDS: OPS]]` |
| CI not reliably running; production has been built from a long-lived feature branch; dev tooling can write to the production namespace | Weak change management | Delivery-pipeline workstream |
| Helper endpoints (image, avatar, calendar proxy) unauthenticated and not SSRF-guarded, no rate limiting | Abuse and server-side request forgery risk | Security quick-fix workstream |
| No dependency scanning, SAST, SBOM, pen test, threat model | No independent assurance | Phase 2 |
| Relays reject events over 64 KB | Large records fail to sync | Size guard + Blossom offload |
| Third-party scripts loaded from public CDNs in some pages; Google Translate widget | Supply-chain and privacy exposure | Edition hardening |
| Logs and audit retention undefined | | `[[DEPENDS: OPS]]` |

## Compliance posture

No SOC 2, ISO 27001 or penetration-test report exists. Provider is willing to
complete a customer security questionnaire and to discuss a pen test timeline.
GDPR documentation: Privacy Policy, DPA, subprocessor list (this folder).

## Shared responsibility

Customer is responsible for user lifecycle (removing leavers), choosing which
integrations to enable, content placed in free-text fields, and lawful use of
scoring features. Provider is responsible for platform operation and the
measures above.

## Contact

Security reports: we@holons.io. Questionnaires: admin@rigenerativa.it.
