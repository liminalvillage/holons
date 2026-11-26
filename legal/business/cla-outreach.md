# CLA outreach: external authors who committed before the CLA

> **DRAFT — requires review by qualified counsel before use.**

## Why

The [CLA](../../CLA.md) was introduced on **2026-05-22** (commit `4a2a474f`).
Rigenerativa SRL's right to sell a commercial licence (and to run the hosted
Business edition on code under non-AGPL terms) depends on holding sufficient
rights in **every** contribution. Roberto Valenti's exclusive licence to
Rigenerativa covers only code he owns. Code committed by other people before
the CLA is covered, at best, by the AGPL grant implied by the public licence,
which does not let Rigenerativa relicense commercially. This must be closed
before any commercial-licence sale or IP indemnity (Terms of Service 12).

## Method and caveats

Derived from `git log` on all history reachable from `business-legal`,
grouped by author name (no emails recorded here; look them up in the git
history and confirm identity before contacting). Counts include merge-adjacent
commits attributed to the author and are the author-name totals. Some authors
used more than one git identity. Roberto Valenti's own identities (several
laptops and a placeholder `you@example.com`) are excluded. Line-level
authorship was not measured; "areas" are the top-level paths touched.

## Authors to contact

| Git author name | Commits | Active | Areas touched | What to ask |
| --- | --- | --- | --- | --- |
| **polux0** | 24 | 2024-11 to 2025-08 | Sepolia contracts (Splitter, Managed, bundle of holons), `/reward` and `/claim`, distribution of ether/ERC-20 aligned with federation, score/hours currency, holosphere TS compile fixes | Sign the CLA retroactively covering all prior contributions to Holons (including the on-chain contract code); confirm they wrote it personally and not for an employer or client who owns it; confirm no third-party code was pasted in. Note: on-chain features are removed from the Business edition, but the code remains in the commercial licence. |
| **qbfrank** (also appears under a GitHub noreply identity) | 15 | 2025-08 to 2025-12 | Dashboard and web app: AI advisor library, quest-tree generation, design streams, holonic refactor, iCal import/export, calendar, customizable dashboard (PR #9 from the `liminalvillage` org) | Sign the CLA retroactively. Check whether work was done for an organisation (the PR came via `liminalvillage`) and, if so, get that organisation's confirmation or a corporate CLA. Confirm no third-party or AI-generated material with incompatible terms. |
| **Atlas** | 11 | 2026-03 to 2026-04 | MCP server v2.x (roles, checklists, leaderboard, settings, federation, ledger), HTTP API, calendar v1, GunDB warmup fixes, bot entry point | The email domain suggests an automated agent account rather than a person. **Determine who operates it.** If it is Roberto's own agent, document that the work was done on his behalf (a short confirmation note is enough, and the code is covered by the exclusive licence). If a third party operates it, treat as a person/entity and obtain the CLA from that operator. |
| **chryzeitgeist** | 1 | 2025-08 | Calendar component interactivity update | Sign the CLA retroactively, or, because it is a single small change, agree to rewrite/replace it and then record that it was removed. |

Total: **51 commits from 4 external authors** (matches the audit's "about 50
commits from 4 external authors").

## Related item: AI co-authored commits

About 220 commits carry a `Co-Authored-By: Claude ... <noreply@anthropic.com>`
trailer, and 14 more are authored as "Claude". These are not a third-party
copyright holder in the ordinary sense, but copyright in AI-assisted output is
unsettled in the EU and elsewhere. Ask counsel whether to (a) rely on
Roberto's human selection and arrangement and review, and (b) check Anthropic's
terms on ownership of outputs. No outreach to Anthropic is needed. The
trailers are the record.

## Outreach plan

1. Confirm each person's identity and current contact from project history
   (private lookup; do not paste emails into the repository).
2. Send a short message: what Holons is, that it is dual-licensed through
   Rigenerativa SRL, the commercial plans, and a link to `CLA.md`. Offer a
   one-page **retroactive confirmation** ("I accept the CLA for all my past
   contributions to Holons since [first commit date], and confirm I had the
   right to make them").
3. Offer a thank-you (credit in contributors list; optional compensation or
   revenue share is a counsel/founder decision, not made here).
4. Record signed confirmations under `legal/executed/` (gitignored) and note
   completion in a private tracker.
5. If someone declines or cannot be reached: identify their files by
   `git blame`, then rewrite those parts clean-room, or exclude them from the
   commercial distribution, and record the decision.

## Tracking

| Author | Contacted | Response | CLA signed | Notes |
| --- | --- | --- | --- | --- |
| polux0 | | | | |
| qbfrank | | | | |
| Atlas (operator) | | | | |
| chryzeitgeist | | | | |
