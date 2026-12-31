# Exact version and multi-arch index digest, so two builds of one commit use the same
# base layers. Dependabot (.github/dependabot.yml) proposes new patch/minor versions and
# digest refreshes; a move to a new Node major is a manual decision.
# The tag names its Alpine branch, which Dependabot then keeps: plain `-alpine` moved to
# Alpine 3.25, which has no postgresql16-client (see the runner stage). A newer branch is
# a manual decision too, made together with the PostgreSQL client.
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS base

# Install dependencies only when needed
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json* ./
COPY prisma ./prisma/
RUN npm ci
RUN npx prisma generate

# Production-only dependencies for the runtime image (no devDependencies).
# The Prisma CLI is a production dependency, so it survives --omit=dev and
# stays available for boot-time `migrate deploy`.
FROM base AS prod-deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json* ./
COPY prisma ./prisma/
RUN npm ci --omit=dev
RUN npx prisma generate

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Version identity for Settings → Status (CI passes the Git ref name, a branch
# such as `development` or a tag such as `v1.6.2`, and the commit SHA; defaults
# keep local builds working — next.config falls back to package.json).
ARG APP_VERSION=""
ARG GIT_SHA=""
ENV APP_VERSION=$APP_VERSION
ENV GIT_SHA=$GIT_SHA

RUN npm run build

# Production image
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# The entrypoint runs the Prisma CLI on every start; keep it from reporting usage.
ENV CHECKPOINT_DISABLE=1

# Patch the base image's OpenSSL from the Alpine mirror. node:24-alpine lags the
# branch it is built from — it shipped libcrypto3/libssl3 3.5.7-r0 while Alpine
# v3.24 main already carried 3.5.8-r0 (CVE-2026-14456) — and the image-scan gate
# blocks any fixable high, so waiting on an upstream rebuild blocks every merge.
# Targeted rather than a blanket `apk upgrade`, to keep the published image's
# package set predictable. Node links its own bundled OpenSSL, so this changes
# only what the OS-package scanner reads and cannot affect the runtime.
# Minimums, not a bare upgrade: a cached layer kept 3.5.9 (and BusyBox
# 1.37.0-r31) after the mirror had the 2026-12 fixes (CVE-2026-107494,
# CVE-2026-124709, CVE-2026-140044); raise them with the next such fix
# (BusyBox 1.37.0-r33: CVE-2026-38754; r35: CVE-2026-124747).
RUN apk add --no-cache 'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
      'busybox>=1.37.0-r35' 'busybox-binsh>=1.37.0-r35' 'ssl_client>=1.37.0-r35'

# pg_dump and pg_restore for in-app database backups (Settings → Backup & Restore).
# The major version matches the bundled database (postgres:16-alpine in the Compose
# files): pg_dump refuses a newer server, and helprr-db's pg_restore must read the dump.
# The minimums are Alpine's fix for the 2026-11 PostgreSQL client advisories
# (CVE-2026-116304 and others in libpq 18.6 / postgresql16-client 16.15). A cached
# layer otherwise kept the older client after the mirror had the fix, and the
# image-scan gate blocks any fixable high; raise them with the next such fix.
RUN apk add --no-cache 'postgresql16-client>=16.16' 'libpq>=18.7'

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs
RUN mkdir -p /app/logs /app/image-cache /app/backups \
    && chown nextjs:nodejs /app/logs /app/image-cache /app/backups \
    && chmod 700 /app/backups

# npm/Corepack are build tools, not runtime requirements. Prisma is invoked via
# its project-local executable below, so remove the global package managers from
# the published image to reduce attack surface (including bundled dependencies).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/pnpm /usr/local/bin/pnpx

COPY --from=builder /app/public ./public
COPY --from=builder /app/prisma ./prisma

# Standalone output + static assets
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --chown=nextjs:nodejs docker-entrypoint.sh ./
# Run by the helprr-init service, as root, to make the secrets .env does not set.
COPY --chmod=0755 docker/init-secrets.sh ./init-secrets.sh
# The demo's fake upstreams (docker-compose.demo.yml runs them as a second command).
COPY --from=builder /app/demo ./demo

# Prisma CLI needs node_modules for boot-time migrate deploy. Startup calls the
# local `.bin/prisma` directly; the runtime image intentionally contains no npm.
COPY --from=prod-deps /app/node_modules ./node_modules

USER nextjs

EXPOSE 3050
ENV PORT=3050
ENV HOSTNAME="0.0.0.0"
ENV LOG_DIR=/app/logs
# Lets connection hints say "in Docker, localhost means Helprr itself".
ENV HELPRR_RUNTIME=docker
ENV IMAGE_CACHE_DIR=/app/image-cache
# Our shutdown coordinator (src/lib/shutdown.ts) owns SIGTERM/SIGINT and drains
# background work; without this Next.js exits immediately on the first signal.
ENV NEXT_MANUAL_SIG_HANDLE=true

# Node looks names up on at most half of its worker threads (4 by default). With the
# internet down each outside name holds one for 5 seconds or more, and the local apps'
# lookups wait behind them: room for 16 names at once, and src/lib/shared-lookups.ts
# gives each name only one.
ENV UV_THREADPOOL_SIZE=32

# Migrations run in the entrypoint, which then execs node as PID 1 so it
# receives SIGTERM directly (required for graceful shutdown on updates).
CMD ["./docker-entrypoint.sh"]
