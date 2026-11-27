# Tenant relay: one organisation's own Nostr relay

A members-only relay for a Holons organisation tenant (`HOLONS_EDITION=org`).
strfry stores the events. A small NIP-42 gateway in front of it is the only
public listener. Read [docs/business/tenant-isolation.md](../../docs/business/tenant-isolation.md)
first for the threat model.

```
client ──wss──▶ TLS proxy ──▶ auth-gateway.mjs :7778 ──ws──▶ strfry :7777
                                (AUTH, allow-list)           (write-policy.mjs)
```

**Nothing here is deployed by the repo.** Pin image tags before production.

## Files

| File | Role |
| --- | --- |
| `strfry.conf` | strfry: 64 KB events, 20 REQs per connection, negentropy off, write-policy plugin on |
| `auth-gateway.mjs` | NIP-42 gateway: challenge on connect, AUTH verified (kind 22242, challenge, `RELAY_URL`, ±10 min, signature, allow-list); REQ/COUNT/EVENT refused before AUTH; non-member EVENTs `blocked:` |
| `write-policy.mjs` | strfry plugin: the same membership rule, applied again on every stored event |
| `policy.mjs` | the shared rule: members write; NIP-17 gift wraps only when every recipient is a member; AUTH events never stored |
| `allowlist.example.txt` | template for `allowlist.txt` (gitignored): one hex pubkey per line, re-read on change |
| `Dockerfile`, `Dockerfile.strfry`, `docker-compose.yml` | gateway image, strfry plus Node for the plugin, and the two together |

## Run

```sh
cp allowlist.example.txt allowlist.txt     # add every member key, the bot/server key, kiosk device keys
RELAY_URL=wss://relay.acme.example docker compose up -d
# TLS proxy: wss://relay.acme.example → 127.0.0.1:7778
```

`RELAY_URL` must be the exact public URL clients connect to. The AUTH event's
`relay` tag is checked against it, ignoring case, default ports and trailing
slashes.

Point the deployment at it:

```sh
HOLONS_EDITION=org
HOLONS_TENANT=acme
HOLOSPHERE_RELAYS=wss://relay.acme.example
# VITE_ twins for the web app and the kiosk
```

## NIP-46 signer traffic

The org edition's key custody is a NIP-46 signer (`packages/signer`). Its
bunker pubkey is **`SIGNER_PUBKEY`**. Browsers talk to it with throwaway
client keys that are not seated members, so the relay must carry:

- kind 24133 tagged `p=<SIGNER_PUBKEY>`, from any authenticated connection;
- kind 24133 authored by `SIGNER_PUBKEY` (tagged `p=<client>`);
- REQs for kind 24133 tagged `p=<the authenticated key>`.

The signer authenticates (NIP-42) as `SIGNER_PUBKEY`. This rule belongs to
the gateway and the allow-list job.

## Membership

- To seat a key, add it to `allowlist.txt`. To unseat one, remove it. Both
  processes pick up the change on the next event or connection; no restart
  is needed.
- Keep the allow-list in step with the holons' `_members` logs. A key that
  is seated in a holon but missing here cannot sync. Generating the list
  automatically is a follow-up (see the threat model doc).
- An empty or missing allow-list means nobody can read or write. The relay
  fails closed.

## Local check

The gateway is covered by `packages/holosphere/test/tenant-relay-gateway.test.js`,
which runs a member round-trip, an anonymous REQ that gets CLOSED, and a
refused stranger, with a plain relay standing in for strfry. To try the
write policy by hand:

```sh
echo '{"type":"new","event":{"id":"1","kind":1,"pubkey":"<hex>","tags":[]},"sourceType":"IP4"}' \
  | ALLOWLIST_FILE=./allowlist.txt node write-policy.mjs
```
