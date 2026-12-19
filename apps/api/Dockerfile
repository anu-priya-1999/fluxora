# syntax=docker/dockerfile:1

ARG NODE_VERSION=24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
FROM node:${NODE_VERSION} AS base
# Remediate CVE-2026-124747 (fixed in >= 1.38.0-r12) without a broad apk upgrade.
RUN apk add --no-cache --upgrade busybox busybox-binsh ssl_client

FROM base AS deps
WORKDIR /app

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

RUN corepack enable && corepack prepare pnpm@10.34.5 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/evidence/package.json ./packages/evidence/package.json
COPY packages/infrastructure/package.json ./packages/infrastructure/package.json
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/shared-types/package.json ./packages/shared-types/package.json

RUN pnpm install --frozen-lockfile --prod --filter @fluxora/api...

FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

# Remove package managers from final runtime image to minimize attack surface.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack && \
    addgroup -g 10001 -S fluxora && \
    adduser -S -u 10001 -G fluxora -H -s /sbin/nologin fluxora

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=deps /app/packages/infrastructure/node_modules ./packages/infrastructure/node_modules
COPY --from=deps /app/packages/observability/node_modules ./packages/observability/node_modules

COPY package.json pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/src ./apps/api/src
COPY packages/db/package.json ./packages/db/package.json
COPY packages/db/src ./packages/db/src
COPY packages/evidence/package.json ./packages/evidence/package.json
COPY packages/evidence/src ./packages/evidence/src
COPY packages/infrastructure/package.json ./packages/infrastructure/package.json
COPY packages/infrastructure/src ./packages/infrastructure/src
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/observability/src ./packages/observability/src
COPY packages/shared-types/package.json ./packages/shared-types/package.json
COPY packages/shared-types/src ./packages/shared-types/src

RUN chown -R root:root /app && chmod -R a+rX /app

USER fluxora
WORKDIR /app/apps/api

EXPOSE 4000

CMD ["node", "--experimental-strip-types", "--import", "./src/telemetry.ts", "src/server.ts"]
