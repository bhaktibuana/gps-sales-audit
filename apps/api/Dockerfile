# Build from the monorepo root so npm workspaces and @gps-audit/contracts resolve.
FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json

RUN npm ci

COPY apps/api ./apps/api
COPY packages/contracts ./packages/contracts

RUN npm run build -w packages/contracts \
    && npm run build -w apps/api

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /app

# Keep workspace package metadata and built workspace outputs at their original paths.
# The build-stage node_modules includes the workspace links required by the API.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist

# AI Reviewer reads official poster references from the monorepo-relative path.
COPY apps/video-worker/assets/posters ./apps/video-worker/assets/posters
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist

RUN mkdir -p /app/storage

EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
