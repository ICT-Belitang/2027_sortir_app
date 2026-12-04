# syntax=docker/dockerfile:1
# One Dockerfile for the workspace; pick the image with --target api | web.

ARG NODE_VERSION=26
# Keep in step with "packageManager" in package.json.
ARG PNPM_VERSION=12.25.1

# Install and build run on the build machine's own platform (no emulation); the final
# api/web stages only copy files, so one build yields linux/amd64 and linux/arm64 images
# (ICT-17: production runs on Graviton). Nothing in the api's runtime dependencies is
# a native module, so the copied node_modules work on either platform.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
# Node 25+ no longer ships Corepack, so install pnpm with npm.
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /app

# ---- install + build everything once ----
FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
# Public key, baked into the web bundle at build time (.env is not copied into the image).
ARG VITE_CLERK_PUBLISHABLE_KEY=""
ENV VITE_CLERK_PUBLISHABLE_KEY=${VITE_CLERK_PUBLISHABLE_KEY}
RUN pnpm -r build

# ---- api: production dependencies only ----
FROM build AS api-deploy
RUN pnpm --filter @turus/api deploy --prod --legacy /out

FROM node:${NODE_VERSION}-alpine AS api
ENV NODE_ENV=production
# ICT-18: take Alpine security fixes released after the base image, and drop npm/yarn:
# the api never runs them, and their bundled packages are a common source of CVEs.
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=api-deploy --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
# Apply pending migrations, then start. Migrations are idempotent.
CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/server.js"]

# ---- web: static files behind nginx, /api proxied to the api service ----
FROM nginx:1.31-alpine AS web
# ICT-18: take Alpine security fixes released after the base image.
RUN apk upgrade --no-cache
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
# Writes config.js from CLERK_PUBLISHABLE_KEY at start, so one image serves every environment.
COPY --chmod=755 docker/web-config.sh /docker-entrypoint.d/40-web-config.sh
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
