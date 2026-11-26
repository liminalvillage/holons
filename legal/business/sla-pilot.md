# Holons Business: SLA-lite for pilots

> **DRAFT — requires review by qualified counsel before use.**

Applies to the pilot named in the Order Form. It is a best-effort service
statement, not a guaranteed uptime commitment.

> **Dependencies.** Targets marked `[[DEPENDS: OPS]]` cannot be measured or
> met until monitoring, status page and backups exist. Do not sign this
> document until the operator has confirmed the targets are measurable.

## 1. Service targets (pilot)

| Item | Target | Notes |
| --- | --- | --- |
| Availability of web app and tenant relay | 99.0% per calendar month, measured by Provider's uptime probe `[[DEPENDS: OPS]]` | Excludes scheduled maintenance (announced 48h ahead, max 4h/month, preferably 22:00-06:00 CET), force majeure, Customer-caused issues, third-party outages (for example Netlify, Telegram, AI vendors) |
| Support hours | Mon-Fri 09:00-18:00 Europe/Rome, excluding Italian public holidays | Email to [SUPPORT EMAIL] |
| First response | Severity 1: 4 business hours; Severity 2: 1 business day; Severity 3: 3 business days | |
| Data backup | Daily encrypted backup of the tenant relay and media store, retained [14] days `[[DEPENDS: OPS]]` | Restore drill performed before go-live |
| Recovery point / time objectives | RPO 24 h; RTO 24 h (target, not guaranteed) `[[DEPENDS: OPS]]` | |
| Security incident notice | Within 48 hours of confirmation | Per DPA |

Severity: **1** Service unavailable or data loss/exposure suspected for all
users; **2** major feature unavailable, workaround exists; **3** minor defect
or question.

## 2. Remedy

If monthly availability falls below target, Customer may claim a service credit
of 5% of that month's fee per full 0.5 percentage point below target, capped
at 25%, claimed within 30 days. Credits are the sole financial remedy for
availability failures. Persistent failure (below target in 3 months of any 6)
allows termination of the pilot with refund of prepaid unused fees.

## 3. Customer responsibilities

Name two technical contacts; report issues promptly with reproduction steps;
manage its own users; keep devices and keys secure.

## 4. Exclusions and honesty clause

The pilot runs on pre-1.0 software. Features flagged beta carry no targets. No
commitment is given on RPO/RTO or on data erasure beyond the DPA until
`[[DEPENDS: OPS]]` and `[[DEPENDS: ERASURE]]` are delivered.

## 5. Review

Parties review the SLA at the end of the pilot and agree production terms.
