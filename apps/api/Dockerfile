# Build context: repository root
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/admin/package.json apps/admin/
RUN npm ci --workspace apps/api --include-workspace-root=false
COPY apps/api apps/api
RUN npm -w apps/api run build && npm prune --omit=dev --workspace apps/api

FROM node:22-alpine
ENV NODE_ENV=production MIGRATIONS_DIR=/app/db/migrations UPLOAD_DIR=/data/uploads
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/package.json apps/api/
COPY db db
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 3000
# Migrations run before every start; each file applies once.
CMD ["sh", "-c", "node apps/api/dist/db/migrate.js && node apps/api/dist/main.js"]
