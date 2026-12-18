#!/usr/bin/env bash
# نسخة احتياطية كاملة لقواعد MongoDB (قاعدة النظام retail_erp وقاعدة الملفات erp_file_storage)
# المتطلبات: Docker Compose وحاويات المشروع تعمل (حاوية mongo على الأقل)
# الاستخدام من أي مكان:
#   bash infrastructure/backup/backup-mongo.sh
# متغيرات اختيارية:
#   BACKUP_OUT_DIR   مجلد الإخراج (افتراضي: <root>/backups/mongo)
#   BACKUP_KEEP_DAYS حذف الأرشيفات الأقدم من هذا العدد من الأيام (افتراضي: 30، 0 = تعطيل)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/infrastructure/docker/docker-compose.yml"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"
OUT_DIR="${BACKUP_OUT_DIR:-$ROOT_DIR/backups/mongo}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$OUT_DIR/mongo-$STAMP.archive.gz"

mkdir -p "$OUT_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ملف البيئة غير موجود: $ENV_FILE (انسخ .env.example إلى .env أولاً)" >&2
  exit 1
fi

echo "بدء النسخ الاحتياطي لقواعد MongoDB..."
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T mongo \
  mongodump --uri="mongodb://127.0.0.1:27017/?replicaSet=rs0" --archive --gzip > "$OUT_FILE"

if [[ ! -s "$OUT_FILE" ]]; then
  echo "فشل النسخ الاحتياطي: الملف الناتج فارغ" >&2
  rm -f "$OUT_FILE"
  exit 1
fi

chmod 600 "$OUT_FILE"
echo "تم إنشاء النسخة: $OUT_FILE ($(du -h "$OUT_FILE" | cut -f1))"

if [[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] && [[ "$KEEP_DAYS" -gt 0 ]]; then
  find "$OUT_DIR" -maxdepth 1 -type f -name 'mongo-*.archive.gz' -mtime +"$KEEP_DAYS" -print -delete
fi
