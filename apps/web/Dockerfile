FROM node:22-bookworm-slim AS build

WORKDIR /app

ARG VITE_APP_ENV=development
ENV VITE_APP_ENV=${VITE_APP_ENV}

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json

RUN npm ci

COPY apps/web ./apps/web
COPY packages/contracts ./packages/contracts

RUN npm run build -w packages/contracts \
    && npm run build -w apps/web

FROM nginx:1.27-alpine

COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
