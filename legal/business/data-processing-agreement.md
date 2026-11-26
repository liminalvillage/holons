# Holons Business: Data Processing Agreement (GDPR Art. 28)

> **DRAFT — requires review by qualified counsel before use.**

Between **[CUSTOMER LEGAL NAME]**, [ADDRESS] ("**Controller**") and
**Rigenerativa SRL**, [REGISTERED ADDRESS], [VAT / P.IVA] ("**Processor**").
Forms part of the Terms of Service and Order Form.

> **Dependencies.** Annex II (security) describes the **current** state.
> Items marked `[[DEPENDS: KEY]]` are commitments Processor may make only once
> the named workstream is delivered (see [README](./README.md)). Where this
> DPA says "as stated in Annex IV", read it as the pilot position, which is
> weaker than the target position.

## 1. Subject matter, nature, purpose, duration

1.1 Processor hosts and operates the Holons Business service for Controller
(task, role, membership, scheduling, expense and related organisational
records, and optional AI, chat and map features). Processing lasts for the
term of the Terms of Service plus the exit period.

1.2 Categories of data subjects and data: see Annex I.

## 2. Instructions

Processor processes personal data only on Controller's documented
instructions (the agreement, product configuration and written instructions),
including for transfers, unless EU or Member State law requires otherwise, in
which case Processor informs Controller beforehand unless prohibited. Processor
informs Controller if it believes an instruction infringes GDPR.

## 3. Confidentiality

Persons authorised to process are bound by confidentiality. Access is limited
to staff who need it for operation and support.

## 4. Security (Art. 32)

Processor implements the measures in Annex II. Controller has assessed that
they are appropriate to the risk of its intended use. Controller must not
enter special-category data (Art. 9) or criminal-conviction data (Art. 10)
unless Annex IV allows and the measures are agreed to be adequate.

## 5. Assistance

Taking into account the nature of processing, Processor assists Controller,
by appropriate technical and organisational measures, in responding to data
subject requests, and with Arts. 32-36 (security, breach notification, DPIAs,
prior consultation). Requests received directly are forwarded to Controller
within [5] working days and not answered without Controller's instruction.
Administrator tooling for access/export is provided via the Service; erasure
is subject to Annex IV.

## 6. Personal-data breach

Processor notifies Controller without undue delay and in any event within
**48 hours** of becoming aware of a breach affecting Controller's data,
with the information available per Art. 33(3), and updates as facts emerge.
Controller decides on notification to the authority and data subjects.

## 7. Subprocessors

7.1 Controller gives general written authorisation for the subprocessors in
[`subprocessors.md`](./subprocessors.md) as at signature (a published list
with country, purpose and data categories).

7.2 Processor gives [30] days' notice of additions or replacements. Controller
may object on reasonable grounds within [14] days; if unresolved, Controller
may terminate the affected service with pro-rata refund.

7.3 Processor imposes on each subprocessor data-protection obligations no less
protective than this DPA and remains liable for their performance.
[VERIFY: written DPAs with each vendor are not evidenced in the repository
and must be obtained before signature.]

## 8. Audit

Processor makes available the information necessary to demonstrate compliance
and allows audits, including inspections, by Controller or a mandated auditor,
on [30] days' notice, not more than once a year (unless after a breach or
authority demand), during business hours, subject to confidentiality and at
Controller's cost. Processor may satisfy this through third-party reports
(none exist yet; SOC 2 is not on the near-term roadmap) or written
questionnaires.

## 9. International transfers

9.1 Processing is intended in the EEA. Where a subprocessor processes data in
a third country, the transfer relies on (a) an adequacy decision (including
the EU-US Data Privacy Framework for certified recipients), or (b) the
**Standard Contractual Clauses of Commission Implementing Decision (EU)
2021/914**, Module Two (controller to processor) between Controller and
Processor where required, and Module Three (processor to processor) between
Processor and the subprocessor, which the parties incorporate by reference
and complete as follows: Clause 7 (docking) applies; Clause 9(a) Option 2,
[30] days; Clause 11 optional redress: not applied; Clause 17: Option 1,
Italian law; Clause 18: courts of [Italy]; Annexes I-III: Annexes I-III
here. [COUNSEL: confirm; also consider a transfer impact assessment for
each non-adequate recipient, including Telegram.]

9.2 `[[DEPENDS: EDITION]]` By default the Business edition does not send
tenant data to Telegram, Discord or AI providers; Controller's administrators
enable each integration, which Controller thereby instructs.

## 10. Return and deletion

On termination, Processor returns Customer Data (export) and deletes it from
live systems within [30] days, then from backups per the rotation schedule
`[[DEPENDS: OPS]]`, unless law requires retention. Limits on deletion of
replicated and signed records are in Annex IV.

## 11. Liability and precedence

Liability is as in the Terms of Service (Art. 82 GDPR rights of data subjects
unaffected). In conflict with the Terms on data protection, this DPA prevails.

## 12. Term, law

Runs with the Terms of Service. Italian law; courts as in the Terms.

---

## Annex I: Details of processing

- **Controller's data subjects:** employees, members, contractors, volunteers
  and officers of Controller; contacts it enters (guests, partners).
- **Categories of personal data:** name, display name, handle, profile
  picture, email address, public key identifier, role and membership,
  tasks, hours and contribution records, scores and allocation figures
  (if enabled), expense and reimbursement data, calendar and shift data,
  free-text messages and notes, location (hexagon or place, if enabled),
  technical logs (IP, user agent).
- **Special categories:** none intended. Not to be entered. [COUNSEL]
- **Frequency:** continuous. **Duration:** per section 1.

## Annex II: Technical and organisational measures (current state)

See also [`security-overview.md`](./security-overview.md). Summary:

| Area | Current position |
| --- | --- |
| Access control | Application roles are `admin` and `member` only; a capability table gates guarded settings. No fine-grained RBAC. Provider staff access to servers by [PLACEHOLDER: named accounts, MFA required: VERIFY] |
| Authentication | Telegram sign-in, passkey, user-held Nostr key, or Ethereum wallet. Email/OIDC and custodial keys `[[DEPENDS: IDENTITY]]` |
| Key management | Per-user keys are derived from a server secret (`NOSTR_DERIVATION_SECRET`) held in hosting environment variables; there is no KMS and no rotation path today `[[DEPENDS: IDENTITY]]` |
| Encryption in transit | TLS on web endpoints and `wss://` relays |
| Encryption at rest | Application-level NIP-44 sealing of content for private lenses; **tags are not sealed**. Disk encryption at rest on relay hosts: [VERIFY] |
| Integrity | Signed events; append-only protocol log; reads enforced by authority rules |
| Isolation | Namespace per deployment only today; dedicated authenticated tenant relay `[[DEPENDS: ISOLATION]]` |
| Backups | Relay/store backup: [VERIFY: no scheduled encrypted off-site backups or restore drill are evidenced] `[[DEPENDS: OPS]]` |
| Monitoring and logging | No error monitoring, audit log export or alerting evidenced `[[DEPENDS: OPS]]` |
| Secure development | Typecheck, unit tests and lint run locally; CI is not currently reliable. No dependency scanning, SAST or pen test yet |
| Personnel | [PLACEHOLDER: confidentiality undertakings, training] |
| Incident response | [PLACEHOLDER: documented procedure not yet written] |

## Annex III: Subprocessors

As in [`subprocessors.md`](./subprocessors.md) at the date of signature.

## Annex IV: Pilot position on erasure and retention

1. Product deletion creates a tombstone (retaining the record content for
   integrity and sync) and publishes a NIP-09 delete request. Relays may or
   may not honour it. Protocol-log entries (kind 1808) are append-only.
2. **Erasure by crypto-shredding (per-subject keys, content-free tombstones)
   is not implemented** `[[DEPENDS: ERASURE]]`.
3. During the pilot, Art. 17 requests are handled by: (a) removing the
   subject's content through the product; (b) where the data is on a
   dedicated tenant relay, purging the relevant events and backups by
   operator action `[[DEPENDS: ISOLATION]]`; (c) documenting residual copies.
   Processor will not represent that data is irrecoverable.
4. Controller shall not enter special-category data and shall minimise
   free-text personal data about non-members.
