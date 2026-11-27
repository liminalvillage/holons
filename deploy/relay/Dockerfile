# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The NIP-42/NIP-43 gateway. Build from the REPOSITORY ROOT (docker-compose.yml
# sets the context): the gateway imports holosphere's pure modules (the
# `_members` fold, the capability table, NIP-43 claims) from
# packages/holosphere, so the image keeps the repo layout:
#   /app/node_modules           ws, nostr-tools, @noble/* (deploy/relay/package.json)
#   /app/packages/holosphere/   the holosphere sources (ESM)
#   /app/deploy/relay/          the gateway; its state/ holds membership.json
# strfry itself runs from Dockerfile.strfry with write-policy.mjs + policy.mjs.
FROM node:22-alpine
WORKDIR /app
COPY deploy/relay/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY packages/holosphere/package.json packages/holosphere/*.js ./packages/holosphere/
COPY packages/holosphere/store ./packages/holosphere/store
COPY deploy/relay/*.mjs ./deploy/relay/
RUN mkdir -p /app/deploy/relay/state && chown node:node /app/deploy/relay/state
WORKDIR /app/deploy/relay
USER node
EXPOSE 7778
CMD ["node", "auth-gateway.mjs"]
