# Holons Business: Terms of Service

> **DRAFT — requires review by qualified counsel before use.**

Version: DRAFT 0.1 | Provider: **Rigenerativa SRL**, [REGISTERED ADDRESS],
[VAT / P.IVA], [REA / company register no.], admin@rigenerativa.it
("**Provider**") | Customer: [CUSTOMER LEGAL NAME] ("**Customer**")

> **Dependencies.** These Terms describe the hosted Business edition.
> Statements marked `[[DEPENDS: KEY]]` are only accurate once the named
> workstream ships (see [README](./README.md)). Today, the default community
> deployment uses shared public Nostr relays and must not be offered under
> these Terms.

## 1. Scope and acceptance

1.1 These Terms govern Customer's access to the hosted "Holons Business"
service (the "**Service**"): the web application, associated APIs, the
chat/CLI/MCP interfaces enabled for Customer's tenant, and related support.

1.2 The Service is for business use by organizations. Customer is not a
consumer. [COUNSEL: confirm treatment of very small organizations and
cooperatives that might claim consumer-like protection.]

1.3 These Terms, the Order Form, the Data Processing Agreement (DPA), the
Subprocessor List and the SLA (if any) form the agreement. In case of
conflict: Order Form, then DPA, then these Terms.

1.4 The Holons software is dual-licensed (AGPL-3.0-or-later / commercial).
Use of the **hosted Service** is governed by these Terms and does not require
Customer to comply with AGPL obligations. Self-hosting needs a separate
licence; see `LICENSING.md`.

## 2. Accounts and users

2.1 Customer designates administrators and is responsible for accounts in its
tenant, for the accuracy of member records, and for promptly removing users
who leave. `[[DEPENDS: IDENTITY]]` Until managed sign-in and session
revocation ship, the removal capability is limited to what the product offers
at the time of the pilot and is described in the Order Form.

2.2 Users must keep credentials and keys confidential. Customer must notify
Provider without undue delay of suspected compromise.

## 3. The Service

3.1 Provider will provide the Service with reasonable skill and care, per the
Order Form and the SLA.

3.2 Features designated "pilot", "beta" or "preview" are provided as-is, with
no service levels other than the SLA-lite.

3.3 Provider may update the Service. It will not materially reduce core
functionality during a paid term without notice and, if the reduction is
material, a pro-rata remedy.

3.4 Unless Customer enables it in writing, the Business edition does not
participate in public federation, on-chain features or third-party chat
channels. `[[DEPENDS: EDITION]]`

## 4. Customer data

4.1 As between the parties, Customer owns "**Customer Data**" (content and
records submitted to its tenant, including members' personal data). Customer
grants Provider the limited licence needed to host, process, back up and
transmit Customer Data to provide the Service.

4.2 Provider processes personal data in Customer Data as **processor** under
the DPA.

4.3 **Architecture notice.** The Service stores records as signed events on
relays and mirrors them in local caches (browsers and servers). Records are
append-oriented, replicated and cryptographically signed. Customer
acknowledges that:

- (a) tenant isolation is provided by a dedicated authenticated relay per
  tenant `[[DEPENDS: ISOLATION]]`. Until it ships, no confidentiality
  commitment beyond the pilot description in the Order Form is given;
- (b) deletion in the product creates a tombstone and a delete request. It is
  **not** a guarantee of physical erasure from every replica or backup.
  Erasure by crypto-shredding `[[DEPENDS: ERASURE]]` is **not yet
  implemented**. How erasure requests are handled during a pilot is stated in
  the DPA and the Order Form.

4.4 **Export.** On request during the term, and for [30] days after it,
Provider will deliver Customer Data in a machine-readable form (event export
and JSON, plus ValueFlows JSON-LD where applicable). [PLACEHOLDER: confirm
format and timing.]

4.5 **AI features.** Where Customer enables AI features, relevant content is
sent to the AI subprocessors in the Subprocessor List. AI features are
**off by default** in the Business edition `[[DEPENDS: EDITION]]`. Outputs may
be inaccurate and Customer remains responsible for resulting decisions. AI
proposed changes are staged for human approval before they take effect.

## 5. Acceptable use

Customer shall not: use the Service unlawfully; upload malware; probe or
attack the Service without written permission; resell the Service without
agreement; or rely on contribution scoring or allocation outputs as the sole
basis for decisions affecting employment or pay where law requires human
involvement. Customer is responsible for informing and consulting workers or
works councils where applicable law requires it before enabling scoring or
allocation features.

## 6. Fees and payment

6.1 Fees are set in the Order Form. Unless stated otherwise: EUR, payable
within 30 days of invoice, plus VAT. [PLACEHOLDER: there is no billing
integration yet; pilots are invoiced manually.]

6.2 Late-payment interest per Italian Legislative Decree 231/2002. [COUNSEL]

## 7. Security, availability and support

7.1 Provider applies the measures in the Security Overview and DPA Annex II,
which describe the **current** state, not the planned state.

7.2 Availability and support: see the SLA. Provider gives no uptime
commitment beyond the SLA-lite.

7.3 Provider will notify Customer without undue delay (target: within 48
hours of confirmation) of a personal-data breach affecting Customer Data.

## 8. Intellectual property

8.1 Provider and its licensors retain all rights in the Service. Customer
receives a non-exclusive, non-transferable right to use the Service during
the term.

8.2 Customer grants no rights in Customer Data other than under 4.1.
Feedback may be used freely by Provider.

8.3 Open-source components remain under their own licences.

## 9. Confidentiality

Each party shall protect the other's non-public information with reasonable
care, use it only for the agreement, and disclose it only to those who need to
know and are bound by equivalent duties, for the term and [3] years after.
Exceptions: public, independently developed, lawfully received, or compelled
by law.

## 10. Warranties and disclaimer

10.1 Each party warrants it has authority to enter the agreement.

10.2 Except as stated, the Service is provided "as is" and Provider disclaims
implied warranties to the extent permitted by law. Provider does not warrant
uninterrupted or error-free operation. Customer acknowledges the Service is
pre-1.0 software. [COUNSEL: check unfair-terms rules and the art. 1341/1342
c.c. separate written approval of onerous clauses.]

## 11. Liability

11.1 Nothing limits liability for wilful misconduct, gross negligence, death
or personal injury, or anything that cannot be limited by law.

11.2 Subject to 11.1, each party's aggregate liability is limited to the fees
paid or payable for the 12 months before the event [PLACEHOLDER: for pilots,
the pilot fee, with a floor of EUR [X]]. Neither party is liable for indirect
or consequential loss, or loss of profit or goodwill.

11.3 Customer acknowledges that, because of distributed replication, Provider
cannot guarantee deletion of content already replicated outside Provider's
control (for example data a user chose to export or federate).

## 12. Indemnity

Provider will defend Customer against third-party claims that the Service
infringes intellectual property rights, subject to prompt notice and control
of the defence. Customer will defend Provider against claims arising from
Customer Data or unlawful use. [COUNSEL: confirm scope. Chain of title for
pre-CLA contributions is being regularised, see `cla-outreach.md`; this
should be closed before giving an IP indemnity.]

## 13. Term and termination

13.1 Term and renewal per the Order Form.

13.2 Either party may terminate for uncured material breach after 30 days'
notice. Provider may suspend for security risk or non-payment after notice
where practicable.

13.3 On termination Provider makes Customer Data available per 4.4, then
deletes it from live systems within [30] days. Copies in encrypted backups
expire on the backup rotation schedule [PLACEHOLDER: not yet defined,
`[[DEPENDS: OPS]]`]. Records replicated to shared relays before dedicated
tenant relays are in use cannot be recalled `[[DEPENDS: ISOLATION]]`.

## 14. Changes to terms

Provider may change these Terms for future terms on 30 days' notice. Material
adverse changes do not apply to the current paid term without consent.

## 15. Governing law and jurisdiction

Italian law governs. The courts of [CITY, e.g. Provider's seat] have
exclusive jurisdiction, subject to mandatory law. [COUNSEL: consider
arbitration or customer-seat options for non-Italian EU customers.]

## 16. General

Entire agreement; written amendments; assignment only with consent (except to
a successor of the business); severability; force majeure; notices by email to
the addresses in the Order Form; no third-party rights. Language: [English /
Italian]; in case of discrepancy [Italian] prevails. [COUNSEL]
