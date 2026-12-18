#!/usr/bin/env bash
# استعادة نسخة احتياطية من MongoDB (تستبدل البيانات الحالية للمجموعات الموجودة في الأرشيف)
# الاستخدام:
#   bash infrastructure/backup/restore-mongo.sh backups/mongo/mongo-20260101T020000Z.archive.gz
# تحذير: أوقف الخادم الخلفي قبل الاستعادة لمنع الكتابة أثناء الاستعادة:
#   docker compose --env-file .env -f infrastructure/docker/docker-compose.yml stop backend web
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "الاستخدام: $0 <ملف-الأرشيف.archive.gz>" >&2
  exit 1
fi

ARCHIVE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
if [[ ! -f "$ARCHIVE" ]]; then
  echo "ملف الأرشيف غير موجود: $ARCHIVE" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/infrastructure/docker/docker-compose.yml"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"

echo "استعادة الأرشيف: $ARCHIVE"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T mongo \
  mongorestore --uri="mongodb://127.0.0.1:27017/?replicaSet=rs0" --archive --gzip --drop < "$ARCHIVE"

echo "اكتملت الاستعادة. أعد تشغيل الخدمات:"
echo "  docker compose --env-file .env -f infrastructure/docker/docker-compose.yml up -d backend web"
echo "ملاحظة: نسخ ملفات GridFS الاحتياطية (BACKUP_DIR/files) تُستعاد بنسخ مجلد النسخ الاحتياطي كاملاً."
