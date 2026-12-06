# Open Belfry

An [Open Belfry](https://openbelfry.org) is a community's own Nostr home on its
own server: a members-only relay, a groups relay for channels, a Blossom file
server and a signer that holds each member's key under an address like
`name@community.org`. Its own description of an app that fits: *a Nostr app
that uses the relay of your belfry*, where members *bring their own identity
and their own data*.

Holons already is a Nostr app (records are signed events on relays, see
[nostr-onboarding.md](./nostr-onboarding.md)). This page says what it takes to
run Holons on a belfry, what is built, and what has not been tried yet.

Status: **draft**, 2026-12-05. Written against `open-belfry/server` and
`open-belfry/chat` as published that day, and the `belfry.json` that
`openbelfry.org` served.

## Where it stands

| Piece | State |
| --- | --- |
| Find a belfry from a domain or a member's address | Built: `@holons/core/belfry` `discoverBelfry`. Checked against `openbelfry.org` and `belfry.sh`. |
| Settings that put a bot or server on the belfry's relay and file server | Built: `belfryHolonsEnv`. The settings themselves are the existing ones (below). |
| Sign in with a belfry address: the protocol | Built and unit-tested: `createBelfryPkce`, `belfryAuthorizeUrl`, `readBelfryCallback`, `exchangeBelfryCode`. **Never run against a belfry**: a belfry answers only apps one of its admins approved. |
| Sign in with a belfry address: the button in `apps/web` and the kiosk | **Not built.** See "What is left". |
| A service key (the bot) asks to join as an agent | Built and unit-tested: `requestBelfryAgentSeat`, `belfryAgentSeat`. **Never sent to a belfry** (it e-mails the admins). |
| Holosphere against the rules of a belfry's community relay | Audited 2026-12-05 against the relay's source and settings, and against `relay.openbelfry.org`'s NIP-11 document: see "Holosphere on a belfry's relay". Seven defects found and fixed, with tests (2026-12-06: refused writes, grants in chat, profiles, uploads). **Never run on a belfry's relay itself.** |
| The bot in a belfry's channels (a `belfry-ui` next to `telegram-ui`) | **Not built.** |

## Find the belfry

```ts
import { discoverBelfry } from '@holons/core/belfry';

const belfry = await discoverBelfry('xavier@community.org'); // or 'community.org'
// belfry.relays.community  wss://relay.community.org    profiles, calendar, private messages
// belfry.relays.groups     wss://groups-relay.…         channels and to-do lists (NIP-29)
// belfry.blossom           https://blossom.community.org
// belfry.signIn            the sign-in page for web apps
```

It reads `https://<domain>/.well-known/belfry.json` (served with
`Access-Control-Allow-Origin: *`, so a browser can ask). Every address in the
document is checked and dropped unless it is `https://` (pages, APIs) or
`wss://` (relays): the document names where a person is sent to sign in.

## Run Holons on a belfry's relay

`belfryHolonsEnv(belfry)` gives the lines for `.env`:

```sh
HOLOSPHERE_RELAYS=wss://relay.community.org
HOLOSPHERE_RELAY_AUTH=wss://relay.community.org   # the relay asks for NIP-42 AUTH
MEDIA_SERVERS=https://blossom.community.org
VITE_HOLOSPHERE_RELAYS=wss://relay.community.org
VITE_MEDIA_SERVERS=https://blossom.community.org
```

The community relay takes events only from keys the belfry let in. For the
bot's key (`HOLOSPHERE_NSEC`) that means joining as an admin's agent:

```ts
import { requestBelfryAgentSeat, belfryAgentSeat } from '@holons/core/belfry';
import { signerFromSecretKey } from '@holons/core/holosphere';

const { sign } = signerFromSecretKey(botSecretHex);
await requestBelfryAgentSeat(belfry, { name: 'Holons', about: 'Tasks, events and offers', forAdmin: 'xavier@community.org' }, sign);
// an admin answers at https://belfry.<domain>/agents; then
const seat = await belfryAgentSeat(belfry, sign); // { state: 'approved', owner }
```

The request e-mails the belfry's admins. Send it once, when the operator says
so; never from a start-up path or a schedule.

### What the two already share

With standard-kind projections on (the default), Holons publishes quests and
events as NIP-52 (31923 / 31922, RSVPs as 31925), offers as NIP-99 (30402) and
profiles as kind 0. A belfry's chat reads those same kinds from its community
relay for its calendar and profiles (`KINDS_MAIN` in `open-belfry/chat`
`src/core/sync.ts`). So the wire formats meet. Whether a Holons event then
shows in a belfry's calendar the way its own events do has not been tried.

A belfry's to-do lists are its own kinds on the groups relay (2100, 2101,
2103; `belfry.<domain>/skills/todos.md`). Holons tasks do not project to
them.

## Holosphere on a belfry's relay

What the data layer does on the wire, held against what a belfry's services
accept. "Read" means checked in both sources; "run" means run here against
`spike/mini-relay.js` playing the rule (`test/relay-belfry.test.js`); nothing
was written to a real belfry.

The community relay is rnostr with `infra/relay/rnostr.toml`. A belfry runs
the official 0.4.9 image unless `RELAY_IMAGE` names Belfry's own newer build
(`openbelfry.org` does; both report version 0.4.9).

| Holosphere does | The belfry | Verdict |
| --- | --- | --- |
| Records as kind 30078, `d` = `holon/lens/id` | rnostr 0.4.9 reads `d` from `tags[0]` alone; anything else is filed under the empty identifier (`db/src/key.rs`) | **Was broken, fixed.** `d` used to be the third tag: every record of a key would have replaced that key's previous record. `d` is now `tags[0]` (`nostr-events.js`). Run. |
| Cold read: pages of 500 by `until`, a short page ends the walk | `max_limit = 300`: a larger `limit` is clamped without a word | **Was broken, fixed.** A lens with more than 300 records stopped at 300 for good. The transport now pages at the cap the relay names in NIP-11 (`relay-transport.js` `pageCap`). Run. |
| Catch-up: one query since the cursor, no `limit` | a filter without `limit` gets 300, newest first | **Was broken, fixed** (also on strfry, at 500). More than 300 writes since the last pull lost the older ones and moved the cursor past them. A full answer is now walked back to the cursor. Run. |
| Append-only logs as kind 1808; standard kinds 0, 5, 7, 8, 9000/9001/9021, 30003, 30009, 30402, 31922/31923/31925, 39000–39002 | no kind is refused; kinds 8571–8573 are private to their `p` tags, and Holosphere uses none of them | Fits. Read. |
| NIP-42 AUTH on the relays named in `auth` (`HOLOSPHERE_RELAY_AUTH`) | reading and writing need AUTH as a key the belfry let in | Fits. Read; the same path is tested against the tenant relay. |
| Events by other keys on one connection: the holon key, members' keys, the throwaway key of a gift wrap | the whitelist is on the AUTHed key (`pubkey_whitelist`), not on the author (`event_pubkey_whitelist` is unset) | Fits. Read. |
| A remote signer: any of `SIGNER_DEFAULT_KINDS`, NIP-44 both ways | the signer signs every kind (`infra/keycast/policy.sql`, `allowed_kinds: null`); NIP-44 is not gated | Fits. Read. |
| One live REQ per relay, at most 10 filters, 6 queries at once | `max_subscriptions = 20`, `max_filters = 10` | Fits. Read. |
| Events up to 64 KB | `max_message_length = 524288` | Fits. Read. |
| Pictures: `PUT /upload`, kind 24242 with `t`, `x`, `server`, `expiration` (5 minutes) | Blossom behind a gate: the same tags, at most 24 hours, the signing key must hold an active pass; 25 MB; images, audio, video, PDF, text | Fits for a key that is in. Read. A member signed in through the belfry's signer uploads too: `uploadBlob` takes a remote signer (it used to need a key in the browser). |
| No COUNT, search or negentropy | none of the three is built into the relay | Fits. Read. |
| A write the relay refuses: `restricted:` | the newer relay build says `restricted: pubkey not in whitelist` to a key that is not in (the official 0.4.9 image says `auth-required:`) | **Was broken, fixed.** `restricted:` was a final verdict, so what a bot wrote before an admin let it in was never sent again. On a relay we sign in to it now means "not yet": the write stays in the outbox and goes out once the key is in (`relay-transport.js` `NOT_LET_IN`). Run. |
| Key grants: a gift wrap (kind 1059) to the reader | the chat shows every kind 14, 15 and 1301 it unwraps (`open-belfry/chat` `core/dm.ts`) and skips the rest | **Was broken, fixed.** A grant was a kind-14 message, so the member would have seen its JSON, key included, as a private message. The event inside the wrap is now NIP-78 application data (kind 30078, `d` = `holons/grant`); grants sent the old way are still read (`privacy.js` `GRANT_KIND`). Run. |
| The `users` projection: kind 0 signed by the person's key | the belfry publishes the member's profile, `nip05` (`name@community.org`) included | **Was broken, fixed.** Kind 0 was built from the Holons record alone and replaced whatever the key had. It is now signed over the key's current profile: `name`, `display_name`, `about` and `picture` follow the record, every other field is handed back (`@holons/core/nostr` `profileOver`, `projections.js` `over`). With no relay answering, the profile waits for the next write. Run. |

### What does not fit yet

- **60 events a minute per address** (`rate_limiter`). One quest with
  RSVPs is several events; an import or a first publication of a holon is
  hundreds. The outbox retries `rate-limited:` on its backoff (5 s to
  5 min), so nothing is lost, but a large first sync takes hours.
- **Events older than three years are refused**
  (`max_event_time_older_than_now`), so moving an old dataset to a belfry by
  copying events verbatim leaves the oldest behind.
- **NIP-29 on the groups relay.** Holosphere publishes 39000–39002 signed by
  the holon key because strfry has no NIP-29. A belfry's groups relay (zooid)
  signs those itself and takes only its own. Holons records stay on the
  community relay; a holon is not a belfry channel.
- **A relay that clamps and names no cap** is still read short: the fix
  reads the cap from NIP-11. A belfry's relay names it.
- **Every gift wrap addressed to the member is opened** to find the grants
  among them, as any NIP-59 client must: what is inside a wrap shows only
  once it is open. Holosphere keeps the grants and drops the rest unread,
  but through the belfry's signer that is two decrypt requests a wrap, the
  member's private chat included.
- **A key that is never let in keeps its writes.** Held writes are resent
  every five minutes at the slowest; the outbox holds one event per record,
  so it grows with what was written, not with time.

## Sign in with a belfry address

The person types `name@community.org`. The app:

```ts
import { discoverBelfry, createBelfryPkce, belfryAuthorizeUrl, readBelfryCallback, exchangeBelfryCode } from '@holons/core/belfry';
import { remoteSignerFromBunker } from '@holons/core/holosphere';

const app = { clientId: 'holons', redirectUri: 'https://app.holons.io/auth/belfry' };

// 1. leave for the belfry's sign-in page (keep pkce and the domain in sessionStorage)
const belfry = await discoverBelfry(address);
const pkce = createBelfryPkce();
location.assign(belfryAuthorizeUrl(belfry, app, pkce));

// 2. back on redirectUri
const { code } = readBelfryCallback(location.search, pkce.state);
const session = await exchangeBelfryCode(belfry, app, { code, verifier: pkce.verifier });

// 3. connect: the member's key signs, the app holds only a client key
const signer = await remoteSignerFromBunker({ bunker: session.bunkerUrl, expectPubkey: session.pubkey });
```

`signer` is the `RemoteSigner` that `createHoloSphere` already takes in the
org edition, so nothing below the sign-in screen changes. The server session
is the existing key route: a NIP-98 proof for `POST /api/auth/key`, signed
through `signer.signEvent`, provider `nostr`.

Rules a belfry sets (`belfry.<domain>/skills/app.md`):

- **An admin approves the app first**, by the address of `redirectUri`
  (without query or fragment). Until then a member's sign-in sends the admins
  a request, and the app gets no answer at all: the belfry shows its own page.
  Every Holons deployment has its own address, so each is approved separately.
- One client key per device and sign-in. Signing out forgets the bunker URL
  and the client key; `belfryLogoutUrl` also ends the belfry's own sign-in.
- A member who holds their own key is answered `own_key`: they sign in with
  their own signer (the existing "own Nostr key" method).

## What is left

1. **The sign-in button** in `apps/web` (`Splash.svelte`, `stores/auth.ts`,
   the layout's restore path) and the kiosk: an `adoptBelfry` next to
   `adoptRemote`, a return page at `/auth/belfry`, and the client key and
   bunker pointer kept for reloads the way `lib/auth/remoteSigner.ts` keeps
   the tenant signer's.
2. **A first run against a real belfry**: get one deployment approved, sign
   in, write and read a holon on its community relay. The audit above is a
   reading of both sources plus a stand-in relay, not that run.
3. **The bot in channels**: a `belfry-ui` that reads and posts in NIP-29
   channels (kinds 9 and 1111) with buttons (`docs/actions.md` in
   `open-belfry/server`), the way `telegram-ui` does in a Telegram group.
4. **To-dos**: a codec between the `quests` lens and a channel's to-do list
   (2100 / 2101 / 2103), under the rules of [nostr-interop.md](./nostr-interop.md)
   (foreign records are read-only; trust is per community).
