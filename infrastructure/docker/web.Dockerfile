# syntax=docker/dockerfile:1.7
# ---------------------------------------------------------------------------
# صورة واجهة الويب: بناء Vite ثم تقديمها عبر Nginx مع وكيل عكسي للـ API
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/web/package.json apps/web/
COPY apps/pos-desktop/package.json apps/pos-desktop/
COPY packages ./packages

RUN npm ci --workspace @erp/web --include-workspace-root

COPY apps/web ./apps/web

RUN npm run build -w @erp/web

# ---------------------------------------------------------------------------
FROM nginx:1.27-alpine AS runtime

COPY infrastructure/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
