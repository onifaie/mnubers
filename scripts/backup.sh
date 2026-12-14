#!/usr/bin/env bash
# Daily database backup. Keeps the last 14 dumps.
# BACKUP_DIR defaults to ~/mnubers-backups; point it at iCloud Drive or an external disk to keep copies off the machine.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
DIR=${BACKUP_DIR:-$HOME/mnubers-backups}
mkdir -p "$DIR"
FILE="$DIR/mnubers-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose exec -T db pg_dump -U mnubers --clean --if-exists mnubers | gzip > "$FILE.tmp"
mv "$FILE.tmp" "$FILE"
ls -1t "$DIR"/mnubers-*.sql.gz | tail -n +15 | xargs -r rm -f
echo "تم: $FILE"
