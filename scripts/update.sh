#!/usr/bin/env bash
# Updates to the latest code: backup first, then pull and rebuild. Database migrations run automatically on start.
set -euo pipefail
cd "$(dirname "$0")/.."
./scripts/backup.sh
git pull --ff-only
docker compose up -d --build
docker image prune -f >/dev/null
echo "تم التحديث."
