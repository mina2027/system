# syntax=docker/dockerfile:1.7
# ---------------------------------------------------------------------------
# صورة الخادم الخلفي (API + العمال الخلفيون والموزّعات داخل العملية نفسها)
# لا توجد حاوية منفصلة للعمال: startBackground() يعمل داخل هذه العملية.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build

WORKDIR /app

# أدوات بناء احتياطية لو احتاجت حزمة أصلية (sharp عادةً تستخدم ثنائيات جاهزة)
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# نُنسخ ملفات الحزم أولاً للاستفادة من طبقات الكاش في npm ci
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/web/package.json apps/web/
COPY apps/pos-desktop/package.json apps/pos-desktop/
COPY packages ./packages

# تثبيت اعتماديات مساحة عمل الخادم فقط (بدون Electron أو اعتماديات الويب)
RUN npm ci --workspace @erp/backend --include-workspace-root

COPY apps/backend ./apps/backend

RUN npm run build -w @erp/backend \
  && npm prune --omit=dev

# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=4000 \
    BACKUP_DIR=/app/backups

WORKDIR /app

# node_modules بعد prune (اعتماديات الإنتاج فقط) + الحزم المشتركة + مخرجات البناء
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/backend/package.json ./apps/backend/package.json
COPY --from=build /app/apps/backend/dist ./apps/backend/dist
COPY --from=build /app/apps/web/package.json ./apps/web/package.json
COPY --from=build /app/apps/pos-desktop/package.json ./apps/pos-desktop/package.json
COPY --from=build /app/packages ./packages
COPY assets/fonts ./assets/fonts

# مجلد النسخ الاحتياطي للملفات (يُثبَّت عليه حجم دائم في docker-compose)
RUN mkdir -p /app/backups && chown -R node:node /app/backups

USER node

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/backend/dist/server.js"]
