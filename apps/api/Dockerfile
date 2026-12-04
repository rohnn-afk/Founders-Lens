FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/dispatcher/package.json apps/dispatcher/package.json
COPY packages/transcript-contract/package.json packages/transcript-contract/package.json

FROM workspace AS build
RUN npm ci --workspace=@founders-lens/api --include-workspace-root --include=dev --ignore-scripts
COPY tsconfig.base.json prisma.config.mjs ./
COPY apps/api/tsconfig.json apps/api/tsconfig.json
COPY apps/api/prisma/schema.prisma apps/api/prisma/schema.prisma
COPY apps/api/src apps/api/src
COPY packages/transcript-contract/index.ts packages/transcript-contract/index.ts
RUN npm run db:generate && npm run build --workspace=@founders-lens/api

FROM workspace AS dependencies
RUN npm pkg delete devDependencies \
    && npm ci --workspace=@founders-lens/api --include-workspace-root=false --omit=dev --omit=peer --ignore-scripts

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runtime
WORKDIR /app
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg && apt-get update && apt-get -y upgrade && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ARG SOURCE_SHA
LABEL org.opencontainers.image.source="https://github.com/rohnn-afk/Founders-Lens" \
      org.opencontainers.image.revision=$SOURCE_SHA
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=dependencies /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/packages/transcript-contract ./packages/transcript-contract
USER 1000:1000
ENTRYPOINT ["node"]
CMD ["apps/api/dist/main.js"]
