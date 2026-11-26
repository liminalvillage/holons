# Runbook: backup, restore and restore drill

Scope: the two stateful, relay-side stores — the **strfry** event database (the
source of truth for every holon) and the **Blossom** blob store (pictures,
attachments). Everything in `deploy/backup/`.

Why this matters: relays are the only wire and the system of record. A lost
strfry DB without a backup is lost organisational data. Clients keep a local
cache, but it is not a backup and is not complete.

## 1. What is backed up

| Store | How | Consistency | Restic tag |
| --- | --- | --- | --- |
| strfry DB | `strfry export` streamed as JSONL (all events, signed, verbatim) | LMDB read snapshot, no downtime | `<prefix>-strfry` |
| Blossom blobs | `BLOSSOM_DIR` files (named by sha256) | immutable, content-addressed | `<prefix>-blossom` |

Encryption is client-side (restic: AES-256-CTR + Poly1305-AES) before upload.
Deduplicated, so nightly runs after the first are incremental. Retention:
14 daily / 8 weekly / 12 monthly (tunable). Because events are signed, a
restored export is verifiable end to end: tampering is detectable.

**Not covered** (document where these live for your deployment): relay and
Blossom config files, the bot/web `.env` secrets (keep in a secret manager),
the `NOSTR_DERIVATION_SECRET` / `AUTH_JWT_SECRET` values (losing the derivation
secret orphans every derived user key — escrow it), and chain/contract state.

## 2. One-time setup (operator, on the relay host)

1. Install `restic` (>= 0.16) and, in docker mode, `docker`.
2. Pick an off-site backend in a different failure domain and, for EU
   customers, an EU region (S3-compatible, B2, or SFTP). Create a **write-only
   / append-only** credential for the job where the provider supports it.
3. `install -d -m 700 /etc/holons`; copy `deploy/backup/backup.env.example` to
   `/etc/holons/backup.env`, `chmod 600`, fill it in.
4. Generate the repository passphrase into `/etc/holons/restic.pass`
   (`openssl rand -base64 32`, `chmod 600`). **Escrow it offline** (password
   manager + sealed paper copy held by a second officer). No passphrase, no
   restore.
5. Create a dead-man's-switch check (healthchecks.io / Uptime Kuma push) that
   alerts if no ping arrives in 26 h; put its URL in `BACKUP_PING_URL`.
6. Dry run: `DRY_RUN=1 deploy/backup/backup.sh` — prints the plan.
7. First real run by hand, then enable the timer:
   `cp deploy/backup/holons-backup.* /etc/systemd/system/ && systemctl enable --now holons-backup.timer`.

## 3. Restore procedures

All restores read from the repository; set the same env (`set -a; . /etc/holons/backup.env; set +a`).

### 3a. Inspect

```sh
deploy/backup/restore.sh list
```

### 3b. Restore the relay (disaster: DB lost or corrupted)

1. Provision a fresh strfry with the production config (same `strfry.conf`,
   write policy, NIP-11 document) and **keep it off the public network** (or
   behind a maintenance page) until import finishes.
2. Pull the export somewhere safe first and sanity-check it:
   ```sh
   deploy/backup/restore.sh strfry latest --to /var/tmp/restore
   wc -l /var/tmp/restore/strfry-export.jsonl
   head -c 400 /var/tmp/restore/strfry-export.jsonl
   ```
3. Import (additive and idempotent; duplicates are skipped):
   ```sh
   deploy/backup/restore.sh strfry latest --into-relay
   ```
   Pick an older snapshot id instead of `latest` to roll back before a bad
   event (e.g. a malicious bulk delete).
4. Verify (section 5), then reopen the relay. Clients and the bot re-sync from
   relays automatically; anything written during the outage that exists only
   in a client's local store is re-published on next connect.
5. If a second relay (e.g. relay.commonshub.dev) is configured, it holds an
   independent copy: events can also be re-seeded from it. Prefer the backup
   as the authoritative source and the peer to fill the gap since the last
   snapshot.

### 3c. Restore Blossom blobs

```sh
deploy/backup/restore.sh blossom latest --to /var/tmp/blossom-restore
rsync -a /var/tmp/blossom-restore/<BLOSSOM_DIR path>/ <BLOSSOM_DIR>/
```

Blobs are named by their sha256; `rsync` never needs to overwrite an existing
file with different content. Spot-check with `sha256sum`.

### 3d. Partial / point-in-time

Restore to a scratch relay or directory (`--to`) and extract only what is
needed from the JSONL with `jq` (e.g. one holon's `#d` tags), then re-publish
those events. Never edit events: signatures bind the content.

## 4. Restore drill (mandatory, quarterly)

An untested backup is a hope, not a backup. The drill restores into a scratch
directory and never touches the live relay or blob store.

```sh
set -a; . /etc/holons/backup.env; set +a
deploy/backup/restore-drill.sh          # exit 0 = PASS
```

It checks: (1) newest strfry snapshot is younger than `DRILL_MAX_AGE_HOURS`
(36); (2) the export restores and contains >= `DRILL_MIN_EVENTS` events and
every line is a well-formed event; (3) a sample of Blossom blobs restore and
their sha256 matches the file name.

Once per year (and after any relay migration) also do a **full rehearsal**:
spin up an empty strfry on a throwaway host, import with `--into-relay`, point
a staging web build at it, and confirm a known holon's tasks, members and a
picture load. Time the whole procedure; that number is your measured RTO.

### Drill log (append a row after each drill)

| Date | Operator | Snapshot id | Events restored | Result | RTO measured | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| _not yet run_ | | | | | | |

## 5. Post-restore verification checklist

- [ ] `curl -s -H 'Accept: application/nostr+json' https://<relay>` returns the NIP-11 document
- [ ] Event count within the expected range of the last known value (`strfry scan '{}' | wc -l`)
- [ ] A known holon loads in the web dashboard with its members and tasks
- [ ] A recent picture URL on Blossom returns 200 and matches its sha256
- [ ] Bot `/health` (see [operations.md](./operations.md)) is `ok`; `/api/health?deep=1` on web is `ok`
- [ ] Backup job re-run succeeds against the restored relay (dead-man's ping received)

## 6. Targets (agree with each customer, state in the order form)

| | Default design target |
| --- | --- |
| RPO (max data loss) | 24 h (nightly); lower by shortening the timer |
| RTO (time to restore) | measured by the annual rehearsal; plan for hours, not minutes |
| Retention | 14 d / 8 w / 12 m |

Hourly backups are cheap (dedup): change `OnCalendar=hourly` to get a 1 h RPO.
A live second relay narrows exposure further without replacing backups
(a replicated bad delete is replicated everywhere; backups are the undo).

## 7. Security notes

- The backup job host holds credentials that can read all organisation data in
  plaintext form of the *export* only transiently (piped, never written to
  disk); the repository itself is ciphertext.
- Use an append-only credential for the nightly job; keep the credential that
  can prune/delete separate and offline.
- Treat the drill scratch directory as sensitive (it is a full export): delete
  it afterwards, ideally on an encrypted volume.
- Private lenses are NIP-44 sealed inside events; a backup does not weaken
  that, and the export is not more readable than the relay itself.
- Under GDPR a backup is processing: list the backup provider as a
  sub-processor, keep it in-region, and note that erasure requests are honoured
  in backups by expiry (max 12 months with default retention) — state this in
  the DPA.

## 8. What this repository does not do

It ships scripts and runbooks only. Provisioning the off-site bucket, the
credentials, the host timer and the monitoring check is an operator task, and
no script here has been run against production.
