FROM node:24.22.3-trixie-slim@sha256:6709bf854652e2d21610e952df82ff9c0b98cc7315acdce75236bbb66bd8aa06 AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/dispatcher/package.json apps/dispatcher/package.json

FROM workspace AS build
RUN npm ci --workspace=@founders-lens/api --include-workspace-root --include=dev --ignore-scripts
COPY tsconfig.base.json prisma.config.mjs ./
COPY apps/api/tsconfig.json apps/api/tsconfig.json
COPY apps/api/prisma/schema.prisma apps/api/prisma/schema.prisma
COPY apps/api/src apps/api/src
RUN npm run db:generate && npm run build --workspace=@founders-lens/api

FROM workspace AS dependencies
RUN npm pkg delete devDependencies \
    && npm ci --workspace=@founders-lens/api --include-workspace-root=false --omit=dev --omit=peer --ignore-scripts

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121 AS runtime
WORKDIR /app
ENV NODE_ENV=production
ARG SOURCE_SHA
LABEL org.opencontainers.image.source="https://github.com/rohnn-afk/Founders-Lens" \
      org.opencontainers.image.revision=$SOURCE_SHA
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=dependencies /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
USER 1000:1000
ENTRYPOINT ["/nodejs/bin/node"]
CMD ["apps/api/dist/main.js"]
