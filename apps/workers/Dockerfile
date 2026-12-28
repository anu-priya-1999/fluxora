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
COPY apps/workers/package.json ./apps/workers/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/evidence/package.json ./packages/evidence/package.json
COPY packages/infrastructure/package.json ./packages/infrastructure/package.json
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/shared-types/package.json ./packages/shared-types/package.json

RUN pnpm install --frozen-lockfile --prod --filter @fluxora/workers...

FROM deps AS sandbox-deps
RUN mkdir -p /sandbox-deps/apps/workers/node_modules/@fluxora && \
    cp -RL /app/apps/workers/node_modules/typescript /sandbox-deps/apps/workers/node_modules/typescript && \
    cp -RL /app/apps/workers/node_modules/web-tree-sitter /sandbox-deps/apps/workers/node_modules/web-tree-sitter && \
    cp -RL /app/apps/workers/node_modules/tree-sitter-wasms /sandbox-deps/apps/workers/node_modules/tree-sitter-wasms && \
    ln -s ../../../../packages/evidence /sandbox-deps/apps/workers/node_modules/@fluxora/evidence && \
    ln -s ../../../../packages/shared-types /sandbox-deps/apps/workers/node_modules/@fluxora/shared-types

# -----------------------------------------------------------------------------
# Target 1: analysis-sandbox
# Distinct, hardened runtime for untrusted Phase 3 static analysis + graph
# projection (`sandbox-worker.ts`). Omits @fluxora/db, @fluxora/infrastructure,
# @fluxora/observability, worker runner, and AI/telemetry modules.
# -----------------------------------------------------------------------------
FROM base AS analysis-sandbox
WORKDIR /app

ENV NODE_ENV=production
ENV TZ=UTC

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack && \
    addgroup -g 10001 -S fluxora && \
    adduser -S -u 10001 -G fluxora -H -s /sbin/nologin fluxora

COPY --from=sandbox-deps /sandbox-deps/apps/workers/node_modules ./apps/workers/node_modules

COPY package.json pnpm-workspace.yaml ./
COPY apps/workers/package.json ./apps/workers/package.json
COPY packages/evidence/package.json ./packages/evidence/package.json
COPY packages/evidence/src ./packages/evidence/src
COPY packages/shared-types/package.json ./packages/shared-types/package.json
COPY packages/shared-types/src ./packages/shared-types/src

COPY apps/workers/src/analyze/broker-auth.ts ./apps/workers/src/analyze/broker-auth.ts
COPY apps/workers/src/analyze/sandbox-worker.ts ./apps/workers/src/analyze/sandbox-worker.ts
COPY apps/workers/src/builder/projection.ts ./apps/workers/src/builder/projection.ts
COPY apps/workers/src/database ./apps/workers/src/database
COPY apps/workers/src/detect ./apps/workers/src/detect
COPY apps/workers/src/events ./apps/workers/src/events
COPY apps/workers/src/incremental/analysis.ts ./apps/workers/src/incremental/analysis.ts
COPY apps/workers/src/incremental/cache.ts ./apps/workers/src/incremental/cache.ts
COPY apps/workers/src/incremental/types.ts ./apps/workers/src/incremental/types.ts
COPY apps/workers/src/modules ./apps/workers/src/modules
COPY apps/workers/src/normalizer ./apps/workers/src/normalizer
COPY apps/workers/src/routes ./apps/workers/src/routes
COPY apps/workers/src/symbols ./apps/workers/src/symbols
COPY apps/workers/src/tree-sitter ./apps/workers/src/tree-sitter

RUN chown -R root:root /app && chmod -R a+rX /app

USER fluxora
WORKDIR /app/apps/workers

ENTRYPOINT ["node", "--experimental-strip-types", "src/analyze/sandbox-worker.ts"]

# -----------------------------------------------------------------------------
# Target 2: workers (default final target)
# Trusted background worker runtime preserving OpenTelemetry initialization
# and job queue processing.
# -----------------------------------------------------------------------------
FROM base AS workers
WORKDIR /app

ENV NODE_ENV=production

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack && \
    addgroup -g 10001 -S fluxora && \
    adduser -S -u 10001 -G fluxora -H -s /sbin/nologin fluxora

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/workers/node_modules ./apps/workers/node_modules
COPY --from=deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=deps /app/packages/infrastructure/node_modules ./packages/infrastructure/node_modules
COPY --from=deps /app/packages/observability/node_modules ./packages/observability/node_modules

COPY package.json pnpm-workspace.yaml ./
COPY apps/workers/package.json ./apps/workers/package.json
COPY apps/workers/src ./apps/workers/src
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
WORKDIR /app/apps/workers

CMD ["node", "--experimental-strip-types", "--import", "./src/telemetry.ts", "src/run.ts"]
