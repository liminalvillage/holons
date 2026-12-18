# @holons/signer: the tenant NIP-46 signer

Key custody for the Business edition (`HOLONS_EDITION=org`). The signer
holds one secp256k1 key per user subject and signs for authorized client
keys over [NIP-46](https://github.com/nostr-protocol/nips/blob/master/46.md)
(kind 24133, NIP-44 encryption) on the tenant relay. A browser never
receives a user's secret key.

```
browser                         web server                   signer
───────                         ──────────                   ──────
client key (fresh per session)
   │ POST /api/auth/signer ───▶ verifies the session
   │   {clientPubkey}           POST /v1/authorize ────────▶ grant(client → subject, role, expiry,
   │                            (HMAC-signed)                       single-use secret)
   │ ◀── bunker://<SIGNER_PUBKEY>?relay=…&secret=… ◀─────────
   │
   └── kind 24133 (NIP-44) on the tenant relay ─────────────▶ connect(secret) → "ack"
                                                              sign_event / nip44_* as the user,
                                                              kind policy, rate limits, audit
logout ─▶ DELETE /api/auth/session ─▶ POST /v1/revoke ─────▶ grant revoked
```

Design reference: Keycast (a team NIP-46 signer with KMS-backed row
encryption and policies).

## Keys and storage

- **User keys**: one per subject (`telegram:<id>`, `email:<addr>`,
  `oidc:<iss|sub>`, the session `sub` spelling). New subjects get a random
  key. Migrated subjects keep their derived key, so their npub is unchanged.
- **Envelope encryption** (`envelope.ts`): each row's secret is encrypted
  with AES-256-GCM under its own random data key (DEK). The DEK is
  encrypted with AES-256-GCM under a key-encryption key (KEK) derived by
  core's `KeyCustody.wrappingKey(row)`. The row id is the AAD of both
  layers. The KEK comes from:
  - `SIGNER_KEY_CUSTODY=env`: `SIGNER_KEK_SECRET`, an HMAC key that never
    leaves the process.
  - `aws-kms`: an AWS KMS `HMAC_256` key through GenerateMac. The KEK is
    recomputed per row and the key material never leaves the HSM.
  - `gcp-kms`: a Cloud KMS `HMAC_SHA256` key version through MacSign.

  A KMS deployment registers the SDK client before calling
  `signerConfigFromEnv(env, { aws })`, in the same way as the web server
  (see `docs/identity-custody.md`).
- **KEK rotation**: put the new secret in `SIGNER_KEK_SECRET` and the old one
  in `SIGNER_KEK_SECRET_PREVIOUS`. Each row is re-wrapped on its next use.
  User keys do not change.
- **Bunker key**: `SIGNER_NSEC` (`holons-signer keygen`). Its pubkey is
  **`SIGNER_PUBKEY`**, the contract with the relay gateway and the web server.

## Stores (`SignerStore`)

| Adapter | Use |
| --- | --- |
| `memory` | tests, embedded dev (`pnpm dev:business`) |
| `json` (`SIGNER_STORE_DIR`) | one node: `signer-state.json` (atomic rewrite, 0600, ciphertext only) + `signer-audit.jsonl` (append-only) |
| database | implement `SignerStore` (schema below) for several instances |

The **audit log** records every operation: subject, client, method, kind,
event id, outcome and time. It never records event content or plaintext.
Each entry is hash-chained to the one before it. `holons-signer verify-audit`
checks the chain, and the JSON store refuses to start on a broken chain.

A database adapter implements the same seven methods. Suggested schema
(PostgreSQL, for example DigitalOcean Managed PostgreSQL):

```sql
create table signer_subjects (
  subject     text primary key,          -- telegram:/email:/oidc:
  pubkey      char(64) not null unique,
  sealed      jsonb not null,            -- SealedSecret (ciphertext only)
  origin      text not null,             -- random | imported
  status      text not null,             -- active | suspended
  previous    jsonb not null default '[]',
  created_at  bigint not null
);
create table signer_clients (
  client_pubkey char(64) primary key,
  subject     text not null references signer_subjects(subject),
  role        text not null,
  secret_hash char(64) not null,
  connected_at bigint, created_at bigint not null,
  expires_at  bigint not null, revoked_at bigint, session_id text
);
create index on signer_clients(subject);
create table signer_audit (             -- INSERT only: revoke UPDATE/DELETE from the app role
  seq bigserial primary key, at bigint not null, subject text not null,
  client text not null, method text not null, kind int, event_id char(64),
  outcome text not null, reason text, prev char(64) not null, hash char(64) not null
);
```

Rate limits and the nonce cache are in-process. With several instances, put
the limiter in shared storage, or give each instance its own share of the
limit.

## Policy

- **Kinds per role.** The table is `@holons/core/auth` `SIGNER_ROLE_KINDS`.
  The default is what Holons writes: 30078, 1808, 13/14/1059 (NIP-17),
  22242, 24133, 0, 31923, 31925, 30402, 30003, 9021, 5 and the NIP-43 relay
  join/leave requests 28934/28936. Viewers get 22242, 24133, 30078, 13, 0, 5,
  28934 and 28936. Override with `SIGNER_ROLE_KINDS` (JSON).
- **Rate limits.** `SIGNER_RATE_PER_MIN` per client (default 240) and
  `SIGNER_SUBJECT_RATE_PER_MIN` per subject (default 600).
- **Grants.** A client key belongs to one subject. Its secret is single-use:
  a second `connect` is refused. A grant ends at `expiresAt` (capped by
  `SIGNER_MAX_CLIENT_TTL_S`, default 7 days), on revoke, on NIP-46 `logout`,
  or when its subject is suspended.
- **NIP-04 is refused.** NIP-44 only.
- **NIP-43 offboarding.** The bunker follows the tenant relay's kind-8001
  "member removed" events (signed by the relay key, NIP-11 `self`). When one
  names a key the signer holds, every client of that subject is revoked at
  once, so a removed member's open tabs stop signing. The relay key is read
  from NIP-11 when the relay lists NIP-43; `SIGNER_RELAY_PUBKEY` pins it, and
  `SIGNER_RELAY_PUBKEY=off` turns this off. Revoking is not suspending: the
  person can still sign in, but the relay no longer admits that key.
- **Shared tier.** `SIGNER_TENANT_RELAY=shared` (or `HOLONS_TENANT_RELAY=shared`)
  runs the bunker on a shared community relay: there is no gateway, so the
  removal follower is off whatever `SIGNER_RELAY_PUBKEY` says. Offboarding is
  then the control API: the web admin calls `POST /api/auth/signer/offboard`
  after removing a seat, and the web server suspends the key
  (`/v1/subjects/suspend {pubkey}`) once it has checked the caller's rank and
  that the key is unseated.

## Control API

The control API is HMAC-signed with `SIGNER_API_SECRET` (see
`@holons/core/auth` `signControlRequest`). Each request carries a timestamp
(±300 s), a single-use nonce and the body hash. Bind it to a private address
(`SIGNER_HTTP_HOST`, default `127.0.0.1`).

| Route | Does |
| --- | --- |
| `GET /v1/health` | `{ ok, pubkey }` (unauthenticated) |
| `POST /v1/authorize` | `{subject, clientPubkey, role?, expiresAt?, sessionId?}` → `{pubkey, bunker, expiresAt}` |
| `POST /v1/revoke` | `{subject, clientPubkey}` or `{subject, all: true}` |
| `POST /v1/subjects/ensure` / `lookup` | the subject's pubkey (`ensure` creates it) |
| `POST /v1/subjects/suspend` / `resume` | offboarding: every client revoked, new grants refused |
| `POST /v1/subjects/rotate` | new random key, `{from, to, proof}` (the old key's signed rotation proof) |
| `POST /v1/audit` | audit entries (`subject?`, `limit?`) |

The web server uses `createSignerControlClient` from `@holons/core/auth`.

## Accounts (Holons ID)

Holons ID (`apps/id`) keeps one key per person and lets several sign-ins open
it. The signer holds both halves: `account:<id>` subjects, and a sign-ins
table that points each `email:…`, `oidc:…` or `telegram:…` at one account.
A tenant signer has no rows there and behaves as before.

| Call | Does |
| --- | --- |
| `POST /v1/accounts/resolve` | the account a sign-in opens, or none |
| `POST /v1/accounts/open` | open it, creating it when there is none: with a new key, with the key the Telegram bot derives (`SIGNER_LAZY_IMPORT=telegram`), or with a key the person brings, sealed to the bunker key (`sealAdoptedKey`) |
| `POST /v1/accounts/link`, `/unlink` | add or remove a way in; never the last, never one that opens another account |
| `POST /v1/accounts/signins` | the ways in to an account |
| `POST /v1/release` | the subject's key, NIP-44 sealed to a client key (`openReleasedKey`). Refused unless `SIGNER_ALLOW_RELEASE=1`; rate-limited and audited |

When two sign-ins are one person is not decided here: that rule is
`@holons/core/auth` `joining.ts`, applied by `@holons/auth-server`.

A released key is out: revoking a device means rotating the key. Back up the
store and the KEK off the server and test the restore before anyone depends
on it; without them every account that did not bring or save its own key is
lost.

## Relay contract (gateway workstream)

The tenant relay must carry NIP-46 traffic for keys that are not seated
members:

- accept kind **24133** events tagged `p=<SIGNER_PUBKEY>` from any
  authenticated connection, including a fresh client key;
- accept kind 24133 events **authored by `SIGNER_PUBKEY`**, tagged
  `p=<client>`;
- let a client read kind 24133 events tagged `p=<itself>`.

The bunker authenticates (NIP-42) as `SIGNER_PUBKEY`. `deploy/relay`'s
NIP-43 gateway implements this contract and always counts `SIGNER_PUBKEY` as
a member.

## Run

```sh
holons-signer keygen                       # SIGNER_NSEC=… SIGNER_PUBKEY=…
export SIGNER_NSEC=… SIGNER_API_SECRET=$(openssl rand -hex 32) SIGNER_KEK_SECRET=$(openssl rand -hex 32)
export SIGNER_RELAYS=wss://relay.acme.example SIGNER_STORE_DIR=/var/lib/holons-signer
holons-signer import subjects.txt          # once, with NOSTR_DERIVATION_SECRET (migration)
holons-signer serve
```

Web server: `SIGNER_URL=http://10.0.0.5:7790`, `SIGNER_API_SECRET`,
`SIGNER_PUBKEY`. The migration runbook and the threat model are in
[`docs/identity-custody.md`](../../docs/identity-custody.md).

### On a DigitalOcean droplet

Run the signer on the tenant relay's droplet, or on a separate droplet in the
same VPC. Nothing here is deployed by the repo.

- Bind the control API to the VPC address (`SIGNER_HTTP_HOST=10.x.x.x`).
  Allow that port in the cloud firewall from the web server only, and never
  publish it.
- Keep `SIGNER_STORE_DIR` on an encrypted block-storage volume. Back it up
  with `deploy/backup/`. The files hold ciphertext only, so a backup without
  the KEK reveals no key.
- DigitalOcean has no customer-managed KMS. Either:
  - keep `SIGNER_KEY_CUSTODY=env`, with `SIGNER_KEK_SECRET` in a root-only
    systemd `EnvironmentFile` (0600) and never on the volume; or
  - point `SIGNER_KEY_CUSTODY=aws-kms|gcp-kms` at a cloud KMS HMAC key, with
    credentials scoped to MAC calls on that one key.
- For more than one instance, use DigitalOcean Managed PostgreSQL through a
  `SignerStore` DB adapter (schema above).
