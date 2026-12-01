FROM node:24.22.3-trixie-slim@sha256:6709bf854652e2d21610e952df82ff9c0b98cc7315acdce75236bbb66bd8aa06 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/dispatcher/package.json apps/dispatcher/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace=@founders-lens/web --include-workspace-root --ignore-scripts
COPY tsconfig.base.json ./
COPY scripts/runtime/next-cli.mjs scripts/runtime/next-cli.mjs
COPY apps/web apps/web
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_FL_WEB_ORIGIN=https://founders-lens-workspace-staging.onrender.com \
    NEXT_PUBLIC_FL_API_ORIGIN=https://founders-lens-staging-api.onrender.com
RUN node -e 'if (!/^pk_test_[A-Za-z0-9_-]+$/.test(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "")) process.exit(1)' \
    && FL_WEB_STANDALONE=1 npm run build --workspace=@founders-lens/web

FROM node:24.22.3-trixie-slim@sha256:6709bf854652e2d21610e952df82ff9c0b98cc7315acdce75236bbb66bd8aa06
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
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
