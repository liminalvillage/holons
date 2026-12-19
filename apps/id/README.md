# Holons ID

One sign-in for every Holons app. A person signs in with an email code,
Google, Microsoft or Telegram; behind every way in there is one Nostr key,
kept encrypted in the signer (`packages/signer`). The key's public id is also
its DID: `did:nostr:<pubkey>`.

```
app ──/authorize (code + PKCE)──▶ Holons ID ──HMAC──▶ signer (the vault)
 ▲                                email code, Google,    account → one key
 └── POST /token ◀── code ─────── Microsoft, Telegram    sign-ins → account
```

## What an app does

1. Make a client key and a PKCE verifier. Send the browser to
   `/authorize?client_id=…&redirect_uri=…&response_type=code&code_challenge=…&code_challenge_method=S256&state=…`
   (optional: `login_hint`, `method`, `ui_locales`).
2. The person signs in. The browser returns to `redirect_uri?code=…&state=…`,
   or `?error=…&state=…`.
3. `POST /token` with `{client_id, redirect_uri, code, code_verifier, client_pubkey}`.

What comes back depends on the app's entry in `HOLONS_APP_CLIENTS`:

| `custody` | Answer                                                                                                                                        | For                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `device`  | `sealed_key`: the account's key, NIP-44 sealed to `client_pubkey` (`openReleasedKey` in `@holons/core/auth`), with `pubkey`, `did`, `profile` | our own apps, which sign on the device and work offline            |
| `signer`  | `bunker`: a NIP-46 connection for `client_pubkey`, with `pubkey`, `did`                                                                       | any other app; the person is asked to allow it, and can cut it off |

A device-custody app may add `key` (`sealAdoptedKey` to `/config`'s
`vault_pubkey`) so a person who already has a Nostr key keeps it. The account
is opened at `/token`, not before, so only the app that started the trip can
say which key it gets.

`GET /config?client_id=…` lists the sign-in methods to show for that app.
`GET /.well-known/did/nostr/<pubkey>.json` is the key's DID document.

## When two sign-ins are one person

| Sign-in                                                                                       | Result                                                                                             |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Email code                                                                                    | opens the account of that address                                                                  |
| Google, for an address Google runs (`@gmail.com`, or a Workspace domain) and says is verified | joins the account of that address                                                                  |
| Any other Google address, and Microsoft                                                       | must first prove an address by code, then joins or opens                                           |
| Telegram                                                                                      | opens its own account (the key the Holons bot already uses); added to another only from `/account` |

Two accounts are never merged: one of the two keys would be lost. The rule is
`@holons/core/auth` `joining.ts`.

## Run it

`pnpm dev:id` from the repository root starts the service on :5180 with an
embedded signer and prints email codes to the terminal
(`scripts/dev-id.mjs`). The variables it reads are in the root `.env.example`
under "Holons ID".

How it is deployed at id.holons.io (services, settings, backup) is in
[deploy/id/README.md](../../deploy/id/README.md).

In production it is a Node server (`pnpm -F holons-id build`, then
`node build`). Set `ORIGIN` to the public URL and `ID_SESSION_STORE_PATH` to a
file that survives restarts, and run one instance: sign-outs, wrong-code
counts and used codes are kept in that file, and without it the service
refuses to sign anyone in.

Give it secrets and a signer of its own (`ID_JWT_SECRET`, `ID_SIGNER_URL`,
`ID_SIGNER_API_SECRET`, `ID_SIGNER_PUBKEY`), shared with no other Holons
server. Its signer runs with `SIGNER_ALLOW_RELEASE=1`, so whoever holds
either secret can ask for any account's key: a break-in at the Business site
or a bot must not be a break-in here. The service refuses to start signing
people in when either secret equals the one another server uses.

## Not here yet

- Adding Telegram to an email account links the sign-in, but does not yet ask
  the bot to seat the account's key in the person's chats.
- `/account` does not list the apps connected through the signer; "Sign out
  everywhere" cuts them all off.
- Sign in with Apple. Until it is offered, the iPhone apps show email only.
