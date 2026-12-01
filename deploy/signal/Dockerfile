# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Holons Signal bot (@holons/signal-ui). Build from the repository root:
#   docker compose -f deploy/signal/docker-compose.yml build
# The Signal account itself lives in the signal-cli-rest-api container; this
# image only holds the bot (holosphere store + stored key under /data).
FROM node:22-slim

ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN corepack enable
# ffmpeg converts AAC voice notes for transcription; DejaVu is the font of the rendered
# task / calendar / roles images (resvg uses system fonts).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

# Only the bot and its workspace dependencies (chat-ui, core, ai-ui, mcp-ui,
# voice-ui, holosphere). The lockfile is not committed in this repo.
RUN pnpm install --filter "@holons/signal-ui..." \
 && pnpm -F @holons/core -F @holons/ai-ui build

RUN mkdir -p /data && chown -R node:node /data
ENV NODE_ENV=production \
    HOLOSPHERE_STORE_DIR=/data/holosphere-store \
    CHAT_HISTORY_DIR=/data/history \
    XDG_CONFIG_HOME=/data/config
VOLUME ["/data"]

USER node
WORKDIR /app/packages/signal-ui
CMD ["pnpm", "start"]
