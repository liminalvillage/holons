# Meeting place deployment (meet.holons.io)

`holons-meeting` from `packages/site-ui`: the one address workshop
participants give their Claude. What it is: [docs/holon-sites.md](../../docs/holon-sites.md).

- **Host:** the relay droplet (`do-relay`), next to `mcp.holons.io`.
- **DNS:** `meet.holons.io` A record in the holons.io zone on Netlify DNS.
- **Code:** `/opt/holons-meeting` (a `pnpm deploy` package, owned by root).
- **Config:** `/etc/holons-meeting.env` (`holons-meeting.env.example`). Nothing in it is secret.
- **Service:** `holons-meeting.service`, on 127.0.0.1:4400. It keeps no state: everything is on the relay.
- **Proxy:** `Caddyfile.snippet`, in `/var/snap/caddy/common/Caddyfile`. After
  editing that file run `caddy reload --config Caddyfile --adapter caddyfile`,
  then `caddy adapt … > caddy.json` (the snap starts from `caddy.json`).

```sh
deploy/meeting/deploy.sh                          # HEAD to do-relay
ssh do-relay journalctl -u holons-meeting -f      # logs
```

Another workshop on the same server: change `MEETING_NAME` and `MEETING_TITLE`.
Sites that named the old place then no longer show here, and the live sections
of their websites fall back to their own text, so run a second service instead
when those should stay up.
