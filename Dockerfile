FROM node:24-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY apps ./apps
COPY db ./db
COPY config ./config
COPY scripts/local ./scripts/local
COPY tests/helpers/synthetic-qris.ts ./tests/helpers/synthetic-qris.ts
RUN npm run build

# The production image keeps the TypeScript API sources because the production
# entrypoint intentionally runs with `node --import tsx`.
FROM node:24-alpine AS production

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/apps ./apps
COPY --from=build /app/db ./db
COPY --from=build /app/config ./config
COPY --from=build /app/dist/web ./dist/web

EXPOSE 4178
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- http://127.0.0.1:4178/healthz || exit 1

USER node
CMD ["node", "--import", "tsx", "apps/api/src/server.ts"]

# Keep this as the final stage so the existing compose.yaml, which does not set
# a build target, continues to run the local fixture launcher.
FROM node:24-alpine AS local

WORKDIR /app
ENV NODE_ENV=local

COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps ./apps
COPY --from=build /app/db ./db
COPY --from=build /app/config ./config
COPY --from=build /app/dist/web ./dist/web
COPY --from=build /app/scripts/local ./scripts/local
COPY --from=build /app/tests/helpers/synthetic-qris.ts ./tests/helpers/synthetic-qris.ts

EXPOSE 4178
CMD ["node", "--import", "tsx", "scripts/local/compose.ts"]
