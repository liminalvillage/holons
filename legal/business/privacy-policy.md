# Holons Business: Privacy Policy

> **DRAFT — requires review by qualified counsel before use.**

Version: DRAFT 0.1 | Rigenerativa SRL, [REGISTERED ADDRESS], [VAT / P.IVA],
contact: admin@rigenerativa.it | DPO: [appointed? COUNSEL to determine whether
Art. 37 GDPR applies] | Supervisory authority: Garante per la protezione dei
dati personali (Italy).

> **Dependencies.** Statements about isolation, erasure and key custody are
> conditional on the workstreams in the [README](./README.md) and carry
> `[[DEPENDS: KEY]]` markers. This policy must not be published while it says
> something the product does not yet do.

## 1. Two roles

- **Controller** for the data Provider holds about its own customers and
  website visitors: account administrators, billing contacts, support
  correspondence, usage and security logs (section 3).
- **Processor** for the personal data inside a Customer's tenant (members'
  names, tasks, hours, expenses, messages and so on). For that data the
  Customer is the controller, its own privacy notice applies, and the
  [DPA](./data-processing-agreement.md) governs.

## 2. Data we process as controller, why, and on what legal basis

| Data | Purpose | Legal basis (Art. 6) | Retention |
| --- | --- | --- | --- |
| Admin and billing contact name, email, role, organisation | Contract, invoicing, service notices | Contract; legal obligation (tax records) | Contract term plus 10 years for accounting records (Italian law) [COUNSEL] |
| Sign-in identifiers (email or OIDC subject, Telegram ID, public key) | Authenticate users to the Service | Contract / legitimate interest | While the account exists |
| Server and security logs (IP address, timestamps, user agent, error traces) | Security, abuse prevention, debugging | Legitimate interest | [PLACEHOLDER: 30-90 days; log retention policy not yet implemented, `[[DEPENDS: OPS]]`] |
| Support emails | Support | Contract / legitimate interest | [24] months |
| Website analytics | Not used at present | - | - |

We do not sell personal data and do not use Customer Data to train AI models.
[VERIFY against each AI vendor's terms before keeping this sentence.]

## 3. Special features that need your attention

- **Public key identity.** Users are identified by a cryptographic public key
  (derived from a sign-in identity or user-held). Public keys and signed
  events are designed to be verifiable by third parties.
- **Contribution scoring and allocation.** Optional features that compute
  scores from recorded work. They are controlled by the Customer, are opt-in
  in the Business edition `[[DEPENDS: EDITION]]`, and Customers are
  responsible for lawful use in an employment context (including worker
  information duties and, where relevant, Art. 22 GDPR and Italian worker
  control rules).
- **AI features.** When enabled by the Customer, the selected content is
  sent to AI providers (see [Subprocessors](./subprocessors.md)). Off by
  default `[[DEPENDS: EDITION]]`.

## 4. Where data is stored and who receives it

Customer Data is stored as signed events on relays operated by Provider and in
local caches on users' devices and servers. Recipients are the subprocessors
listed in [`subprocessors.md`](./subprocessors.md). `[[DEPENDS: ISOLATION]]`
Customer data lives on a dedicated authenticated relay for that Customer; it
is not published to public relays unless a Customer administrator exports it.
**Today, data written in the community edition is readable by anyone on the
relay for that namespace; the tenant relay does not yet exist.**

International transfers: some subprocessors are located in the US or
elsewhere outside the EEA. We rely on the EU-US Data Privacy Framework where
the vendor is certified, and otherwise on the European Commission's Standard
Contractual Clauses (see DPA section 9). [VERIFY per vendor.]

## 5. Retention and deletion

- Customer controls retention of Customer Data. On termination see the Terms
  (export, then deletion from live systems, then backup expiry).
- **Erasure limits (honest statement).** Records are signed, replicated and
  append-oriented. Deleting an item writes a tombstone and a delete request
  to relays; this removes it from product views but does not guarantee
  removal of every replica, backup or protocol-log entry.
  Erasure by **crypto-shredding** (destroying per-subject keys, so retained
  ciphertext becomes unreadable) `[[DEPENDS: ERASURE]]` is **not yet
  implemented**. Until it is, Art. 17 requests are handled on a best-effort
  basis as described in DPA Annex IV, and we recommend Customers avoid
  placing special-category data or free-text personal data about
  non-members in the Service.

## 6. Your rights

Under GDPR you may request access, rectification, erasure, restriction,
portability, and object to processing; and you may withdraw consent where
processing is consent-based. For data in a Customer's tenant, contact the
Customer first; we will assist the Customer within the DPA timelines. For
data we hold as controller, write to admin@rigenerativa.it. You may complain
to the Garante or to your local supervisory authority.

## 7. Security

See the [Security overview](./security-overview.md), which describes the
current state and known gaps.

## 8. Cookies and local storage

The Service uses strictly necessary storage (session token, preferences, local
data cache, outbox) and no advertising or analytics cookies. [VERIFY by
auditing the web and kiosk apps before publishing; the Google Translate
widget and map vendors may set their own cookies.]

## 9. Children

The Service is for organisations and not directed to children under 16.

## 10. Changes

We will post changes here and notify administrators of material changes.
