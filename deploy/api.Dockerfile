# API image for the VPS (linux/amd64). Build from the repo root:
#   docker buildx build --platform linux/amd64 -f deploy/api.Dockerfile -t petcare-api:latest --load .
FROM node:20-slim AS build
RUN corepack enable && corepack prepare pnpm@10.30.2 --activate
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter api...
RUN pnpm --filter @pet-care/shared run build && pnpm --filter api run build
# Self-contained folder with production dependencies only (shared package copied in).
RUN pnpm --filter api deploy --prod --legacy /out && cp -R apps/api/dist /out/dist

FROM node:20-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000 5030 5055
CMD ["node", "dist/main.js"]
