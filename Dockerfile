# syntax=docker/dockerfile:1
# One Dockerfile for the workspace; pick the image with --target api | web.

ARG NODE_VERSION=26
# Keep in step with "packageManager" in package.json.
ARG PNPM_VERSION=12.25.1

FROM node:${NODE_VERSION}-alpine AS base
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
WORKDIR /app
COPY --from=api-deploy --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
# Apply pending migrations, then start. Migrations are idempotent.
CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/server.js"]

# ---- web: static files behind nginx, /api proxied to the api service ----
FROM nginx:1.29-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
