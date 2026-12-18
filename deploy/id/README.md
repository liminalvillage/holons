# Holons ID deployment (id.holons.io)

`apps/id` is the sign-in the Holons apps share: an email code (Google,
Microsoft and Telegram when turned on) in front, one Nostr key per account
behind, kept in a signer of its own. What it is and why is in
[apps/id/README.md](../../apps/id/README.md) and
[docs/identity-custody.md](../../docs/identity-custody.md).

```
browser / phone app ──https──▶ Caddy ──▶ 127.0.0.1:3200 holons-id         (user holons-id)
                                              │ HMAC control API, loopback
                                              ▼
                                         127.0.0.1:7791 holons-id-signer  (user holons-id-signer)
                                              │ vault: /var/lib/holons-id-signer (keys sealed under the KEK)
                                              └─ NIP-46 over wss://relay.holons.io
```

## Where it runs

- **Host:** the relay droplet (`do-relay`), beside the relay, the Business
  site and the MCP server. Caddy there already terminates TLS.
- **DNS:** `id.holons.io`, an A record to that host, in the holons.io zone on
  Netlify DNS.
- **Code:** `/opt/holons-id/{web,signer,ops}`, owned by root.
- **Settings:** `/etc/holons-id/web.env` and `signer.env`, mode 0600, root
  (templates beside this file). systemd reads them; neither service can.
- **State:** `/var/lib/holons-id-signer` (the vault) and `/var/lib/holons-id`
  (sign-outs, spent codes), each 0700 and owned by its service's user.
- **Services:** `holons-id-signer.service` and `holons-id.service`, on
  loopback only. Two users: a break-in at the web app can call the signer,
  but cannot read the vault's files or its master key.

It shares nothing with the Business site but the machine and the mail
account: its session secret, its signer and the signer's secrets are its own
(`apps/id` refuses to sign anyone in otherwise).

## First deploy

1. **DNS.** Add `id.holons.io  A  <the host's address>` in Netlify DNS. Caddy
   gets the certificate by itself once the name resolves.
2. **Check, then ship the code** (from a committed ref):
   ```sh
   deploy/id/deploy.sh --check     # builds the working tree and starts it here; ships nothing
   deploy/id/deploy.sh             # HEAD to do-relay
   ```
3. **Set the server up**, once:
   ```sh
   ssh do-relay /opt/holons-id/ops/provision.sh
   ```
   It makes the two users and their folders, writes both settings files with
   secrets made on the server, copies the mail account the Business site
   sends with, starts both services and adds the Caddy block. It never
   replaces a settings file that is there, and prints no secret.
4. **Keep the master key.** Copy `/etc/holons-id/signer.env` into a password
   manager, yourself, now:
   ```sh
   ssh do-relay cat /etc/holons-id/signer.env
   ```
   `SIGNER_KEK_SECRET` opens every key in the vault and in its backups.
   Without it a restored backup is noise, and every account that did not
   bring its own key is gone.
5. **Back the vault up before anyone signs up** (below).
6. **Point the apps at it:** `VITE_HOLONS_ID_URL=https://id.holons.io` in
   each app's build, and the app's return address in `HOLONS_APP_CLIENTS`
   (`/etc/holons-id/web.env`).

## Later deploys

```sh
deploy/id/deploy.sh            # HEAD
deploy/id/deploy.sh dev        # a branch or commit
```

Both services restart; sessions, accounts and connections survive.

## Turning on Google, Microsoft, Telegram, WhatsApp

Email works from the first start. Each of the others needs a client made at
the provider, then its lines in `/etc/holons-id/web.env` (the template names
them) and `systemctl restart holons-id`:

| Provider | Where | Callback to register |
| --- | --- | --- |
| Google | Google Cloud console → APIs & Services → Credentials → OAuth client (Web) | `https://id.holons.io/oidc/google/callback` |
| Microsoft | Entra admin center → App registrations → Web redirect URI | `https://id.holons.io/oidc/microsoft/callback` |
| Telegram | BotFather → the bot → Login | `https://id.holons.io/telegram/callback` |

Telegram also needs the bot's `NOSTR_DERIVATION_SECRET` in the signer, so a
Telegram sign-in opens the key the bot already derives for that person
(without it the person would be given a new key). That is the bots' master
secret: it goes in encrypted, never into `signer.env` (next section), with
`SIGNER_LAZY_IMPORT=telegram` beside it in `signer.env`.

**WhatsApp** (and Signal) need no client at a provider: the person sends
`login <code>` to the deployment's bot, which vouches for the account
(`@holons/core/auth` chat-login.ts). In `web.env` name the bot's number,
`WHATSAPP_LOGIN_NUMBER=+39…`; in `signer.env` list it,
`SIGNER_LAZY_IMPORT=telegram,whatsapp`, so the account opens the key the bot
derives for that chat account. The web gets the two keys it needs to read the
bot's confirmation from the signer, never the secret itself. Leave the relay
and app-name settings unset on both sides, as the bots do, or set them alike.
A confirmation is told apart by its seal, so a stranger's record under the
same code changes nothing; `CHAT_LOGIN_AUTHORS` (the bots' public keys) also
keeps strangers' records from being fetched at all.

An app shows only the methods its `HOLONS_APP_CLIENTS` entry lists; with no
`methods` it shows every one the server offers.

### Secrets kept encrypted

A setting that must not sit in a file in the clear is stored with
`secret.sh`, which encrypts it with `systemd-creds` and tells the service to
load it. systemd decrypts it when the service starts, into a memory-only
directory only that service can read, and `with-credentials.sh` (the
services' `ExecStart`) hands it to the program under its own name:

```sh
# on the server, as root; the value comes on standard input
printf %s "$VALUE" | /opt/holons-id/ops/secret.sh set holons-id-signer NOSTR_DERIVATION_SECRET
systemctl restart holons-id-signer
/opt/holons-id/ops/secret.sh list
```

From another machine, pipe it through ssh so it is never typed or shown:
`sed -n 's/^NOSTR_DERIVATION_SECRET=//p' .env | tr -d '\r\n' | ssh do-relay /opt/holons-id/ops/secret.sh set holons-id-signer NOSTR_DERIVATION_SECRET`.

What this protects: the file on disk, a copy of it, a backup. What it does
not: root on the server can decrypt it, because the server's own key
(`/var/lib/systemd/credential.secret`; its TPM where it has one) is what
opens it. Any setting of either service can be kept this way.

## Passkeys

An app that holds the key on the device can add a passkey to the account
signed in, and from then on sign in with the passkey alone
(`@holons/core/auth` passkey-signin.ts; `POST /passkey/link` and
`/passkey/open`). Nothing is set up here: the passkey lives in the person's
keychain, and the account lists it under "Ways to sign in", where it can be
removed.

## Phone apps

A phone app that holds the key returns over an https address the phone
verifies as that app's; the service refuses an app's own scheme for it
(`packages/auth-server/src/clients.ts`). For KronOS that address is
`https://rigenerativa.it/app/kronos/auth`:

- **iPhone:** the app is listed under `webcredentials` in
  `rigenerativa.it/.well-known/apple-app-site-association`.
- **Android:** `rigenerativa.it/.well-known/assetlinks.json` lists the
  package and the SHA-256 of the certificate it is signed with. A new
  signing key (Play App Signing) is a new line there.

Both files, and the fallback page at that address, are in the
rigenerativa.it site's repository.

## Backup

The vault is the one thing here that cannot be made again.

```sh
apt-get install -y restic
install -m 0600 /opt/holons-id/ops/backup.env.example /etc/holons-id/backup.env   # then fill it in
openssl rand -base64 32 > /etc/holons-id/restic.pass && chmod 0600 /etc/holons-id/restic.pass
install -m 0644 /opt/holons-id/ops/holons-id-backup.{service,timer} /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now holons-id-backup.timer
systemctl start holons-id-backup && /opt/holons-id/ops/restore-drill.sh
```

- The copies go off the host, encrypted before they leave (restic), every
  six hours. Pick a place that does not fail with this host.
- Keep `/etc/holons-id/restic.pass` in the password manager too.
- The backup holds the keys as ciphertext. The key that opens them
  (`SIGNER_KEK_SECRET`) is deliberately not in it.
- `restore-drill.sh` restores the latest copy to a throwaway folder and has
  the signer's own code read it. Run it after the first sign-in and after
  any change here; a backup that was never restored is a hope. (Before the
  first account there is no vault file, and it says so.)
- The rest of the host (the relay's events, other services' state) is the
  relay backup's job: [`deploy/backup`](../backup), nightly, into the same
  repository under its own tags.

### Restore

On a new host: deploy the code, put the saved `signer.env` and `web.env`
back in `/etc/holons-id` instead of running `provision.sh` for them, then:

```sh
systemctl stop holons-id holons-id-signer
restic restore latest --tag holons-id-vault --target /tmp/vault
install -o holons-id-signer -g holons-id-signer -m 0600 /tmp/vault/vault/* /var/lib/holons-id-signer/
install -o holons-id -g holons-id -m 0600 /tmp/vault/state/* /var/lib/holons-id/
systemctl start holons-id-signer holons-id
```

Accounts made after the last copy are lost; their owners still hold their
key on the devices they signed in on, and can bring it back ("Use a key I
already have").

## Operate

```sh
ssh do-relay journalctl -u holons-id -f              # logs ("[id] sign-in is off: …" names what is missing)
ssh do-relay journalctl -u holons-id-signer -f
ssh do-relay systemctl restart holons-id             # after editing web.env
ssh do-relay 'cd /var/lib/holons-id-signer && set -a && . /etc/holons-id/signer.env && node /opt/holons-id/signer/dist/main.js verify-audit'
```

- Changing `ID_JWT_SECRET` signs everyone out of the service; their apps
  stay signed in (the key is on the device).
- Changing `SIGNER_KEK_SECRET` or `SIGNER_NSEC` without a migration loses
  the vault. Do not.
- One instance only: used codes and guess counts are in a file.
