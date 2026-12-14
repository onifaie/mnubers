#!/usr/bin/env bash
# Restores a backup made by backup.sh:  ./scripts/restore.sh ~/mnubers-backups/mnubers-YYYYMMDD-HHMMSS.sql.gz
# Needs the same .env (same ENCRYPTION_KEY) as the machine that made the backup.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f "${1:-}" ] || { echo "حدد ملف النسخة الاحتياطية."; exit 1; }
read -rp "سيُستبدل محتوى قاعدة البيانات الحالية بالكامل. اكتب نعم للمتابعة: " OK
[ "$OK" = "نعم" ] || exit 1
docker compose stop api
gunzip -c "$1" | docker compose exec -T db psql -q -v ON_ERROR_STOP=1 -U mnubers mnubers
docker compose start api
echo "تمت الاستعادة."
