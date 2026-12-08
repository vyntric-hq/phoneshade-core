# The Phone Shade API (packages/server), built from this workspace.
FROM node:26-alpine AS build
RUN npm install -g pnpm@10.33.0
ENV CI=true
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @phoneshade/server... build \
 && pnpm install --frozen-lockfile --prod --filter @phoneshade/server...

FROM node:26-alpine
RUN adduser -D -H app
WORKDIR /app
COPY --from=build /app /app
USER app
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "packages/server/dist/src/main.js"]
