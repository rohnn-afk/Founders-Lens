FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/dispatcher/package.json apps/dispatcher/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/transcript-contract/package.json packages/transcript-contract/package.json
RUN npm ci --workspace=@founders-lens/web --include-workspace-root --ignore-scripts
COPY tsconfig.base.json ./
COPY scripts/runtime/next-cli.mjs scripts/runtime/next-cli.mjs
COPY apps/web apps/web
COPY packages/transcript-contract/index.ts packages/transcript-contract/index.ts
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_FL_WEB_ORIGIN=https://founders-lens-workspace-staging.onrender.com \
    NEXT_PUBLIC_FL_API_ORIGIN=https://founders-lens-staging-api.onrender.com
RUN node -e 'if (!/^pk_test_[A-Za-z0-9_-]+$/.test(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "")) process.exit(1)' \
    && FL_WEB_STANDALONE=1 npm run build --workspace=@founders-lens/web

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /app
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg && apt-get update && apt-get -y upgrade && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
ARG SOURCE_SHA
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
LABEL org.opencontainers.image.revision=$SOURCE_SHA
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 \
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_PUBLIC_FL_WEB_ORIGIN=https://founders-lens-workspace-staging.onrender.com \
    NEXT_PUBLIC_FL_API_ORIGIN=https://founders-lens-staging-api.onrender.com
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
USER 1000:1000
ENTRYPOINT ["node"]
CMD ["apps/web/server.js"]
