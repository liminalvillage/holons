# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The NIP-42 gateway and the strfry write-policy plugin (both Node). strfry
# itself runs from its upstream image (docker-compose.yml) with this
# directory's write-policy.mjs + policy.mjs mounted and Node available.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY policy.mjs auth-gateway.mjs write-policy.mjs ./
USER node
EXPOSE 7778
CMD ["node", "auth-gateway.mjs"]
