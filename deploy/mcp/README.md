# MCP server deployment (mcp.holons.io)

`packages/mcp-ui` over HTTPS with OAuth, so remote MCP clients (Claude's
custom connectors) connect and each user signs with their own NIP-46
signer. How OAuth works is in [packages/mcp-ui/README.md](../../packages/mcp-ui/README.md).

```
Claude ──https──▶ Caddy (relay droplet) ──▶ 127.0.0.1:3300 holons-mcp (systemd, user holons-mcp)
                                                 │ grants: /var/lib/holons-mcp (AES-256-GCM)
                                                 └─ NIP-46 over wss://relay.holons.io, relay.commonshub.dev
```

## Where it runs

- **Host:** the relay droplet (`do-relay`, 164.90.207.21), next to the relay
  and business.holons.io. Caddy there already terminates TLS.
- **DNS:** `mcp.holons.io` A record in the holons.io zone on Netlify DNS.
- **Code:** `/opt/holons-mcp` (a `pnpm deploy` package, owned by root).
- **State:** `/var/lib/holons-mcp`, mode 0700, owned by `holons-mcp`.
- **Config:** `/etc/holons-mcp.env`, mode 0600 (template: `holons-mcp.env.example`).
  `HOLONS_MCP_STATE_KEY` was generated on the server and exists only there.
- **Service:** `holons-mcp.service` (this folder), listening on 127.0.0.1 only.
- **Proxy:** `Caddyfile.snippet`, in `/var/snap/caddy/common/Caddyfile`.
  After editing it, run `caddy reload --config Caddyfile --adapter caddyfile`,
  then `caddy adapt … > caddy.json`. The snap starts from `caddy.json` on a
  restart, so a stale one drops sites.

## "Sign in with Holons" (business.holons.io)

`HOLONS_WEB_URL=https://business.holons.io` in `/etc/holons-mcp.env` puts
the button on the connect page. The business web app serves `/mcp/connect`
and `/api/auth/mcp`, and its `HOLONS_MCP_PUBLIC_URL=https://mcp.holons.io`
(in `/root/holons-business-env/web.env`) is the only MCP server it sends
bunker URLs to.

business.holons.io is pm2 `business-web`, started with
`node --env-file=/root/holons-business-env/web.env`. Its build was made
elsewhere and copied into `/root/holons-business/apps/web/build`. The source
tree next to it is older than the build, so don't rebuild from it. The
running build is `dev` at da292ceb4 plus the MCP web pages: local branch
`deploy/business-mcp-2026-12-14` (676f709e4). It was built with
`SVELTE_ADAPTER=node VITE_HOLONS_EDITION=org`, which reproduces the earlier
build byte for byte apart from SvelteKit's version stamp. Earlier builds are
kept as `build.bak-<date>` beside it.

## Deploy a new version

```sh
deploy/mcp/deploy.sh            # HEAD to do-relay
deploy/mcp/deploy.sh dev        # a branch or commit
```

## Operate

```sh
ssh do-relay journalctl -u holons-mcp -f         # logs
ssh do-relay systemctl restart holons-mcp        # restart (grants survive)
```

Everyone is signed out if any of these happen: the state key changes, the
state file is lost, or `HOLONS_MCP_PUBLIC_URL` changes (the issuer changes).
Revoking one person's access is done in their signer app, or by the client
revoking its refresh token.
