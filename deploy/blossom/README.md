# blossom.holons.io

Every picture in Holons is stored once on a [Blossom](https://github.com/hzrd149/blossom)
server and referenced by URL (`https://blossom.holons.io/<sha256>.jpg`). A Telegram
file_id opens only with the token of the bot that received it; a Blossom URL opens
for every bot, the web, the kiosk and any Nostr client.

- **Writers:** the Telegram bot hosts each photo it receives
  (`packages/telegram-ui/src/Pictures.ts`), the web hosts uploaded task pictures
  (`TaskModal.svelte`). Both go through `uploadBlob` in `@holons/core/media`,
  which signs a BUD-11 kind-24242 authorization scoped to the blob and server.
- **Readers:** every surface renders a stored `picture` with `pictureUrl` from
  `@holons/core/media`. Hosted URLs are used as they are, and old file_ids still go
  through `/api/image` (where `BOT_TOKENS` holds the other bots' tokens).
- **Config:** `MEDIA_SERVERS` (bot, scripts) and `VITE_MEDIA_SERVERS` (web)
  default to `https://blossom.holons.io`. With more than one server listed, the
  first server that accepts the upload stores it.

## Run it

It runs on the relay droplet (`do-relay`), without Docker: Deno and
blossom-server, both pinned in `install.sh`, as the systemd service
`holons-blossom` on `127.0.0.1:3000`, behind the Caddy that is already there.

1. **DNS.** Add `blossom.holons.io  A  <the host's address>` in Netlify DNS.
   Caddy gets the certificate once it resolves.
2. **Install or update** (safe to run again; it keeps the pictures):

   ```sh
   rsync -a deploy/blossom/ do-relay:/opt/holons-blossom/ops/
   ssh do-relay bash /opt/holons-blossom/ops/install.sh
   ```

3. **Backup.** Set `BLOSSOM_DIR=/var/lib/blossom/blobs` in the host's
   `/etc/holons/backup.env` (see `deploy/backup`).

**Storage is capped.** Any Nostr key may upload a photo (JPEG, PNG, WebP, GIF,
AVIF or HEIC, up to 20 MB), so the pictures live on a disk of their own:
`/var/lib/holons-blossom.img`, 3 GB, mounted at `/var/lib/blossom`. When it is
full, uploads fail and the relay beside it is untouched. To grow it to 6 GB:

```sh
systemctl stop holons-blossom && umount /var/lib/blossom
truncate -s 6G /var/lib/holons-blossom.img   # only ever larger
e2fsck -f /var/lib/holons-blossom.img && resize2fs /var/lib/holons-blossom.img
mount /var/lib/blossom && systemctl start holons-blossom
```

On another host that runs Docker, `docker compose up -d` in this folder starts the
same server on `127.0.0.1:3000`, without the storage cap: put a TLS proxy in front.

The server sends `Access-Control-Allow-Origin: *` itself (BUD-01), which the browser
uploads need.

## Check it

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X PUT https://blossom.holons.io/upload   # 401 = alive
```

Then send a photo with `/task …` to a group. The record's `picture` should be a
`https://blossom.holons.io/…` URL.

## Old pictures

`scripts/rehost-pictures.mjs` copies the Telegram file_ids already in the graph to
Blossom and rewrites each record's `picture`. It dry-runs by default. It needs every
bot's token in `BOT_TOKENS`, because each file_id opens only with its own bot.
