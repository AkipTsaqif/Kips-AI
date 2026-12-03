FROM node:24-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY apps ./apps
COPY db ./db
COPY scripts/local ./scripts/local
COPY tests/helpers/synthetic-qris.ts ./tests/helpers/synthetic-qris.ts
RUN npm run build

FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=local

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/web ./dist/web
COPY --from=build /app/db/migrations ./db/migrations
COPY --from=build /app/scripts/local ./scripts/local
COPY --from=build /app/tests/helpers/synthetic-qris.ts ./tests/helpers/synthetic-qris.ts
COPY --from=build /app/apps/api ./apps/api

EXPOSE 4178

CMD ["node", "--import", "tsx", "scripts/local/compose.ts"]
