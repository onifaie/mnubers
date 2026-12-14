#!/usr/bin/env bash
# Creates (or resets) an admin account inside the running stack. The password is read without echo
# and passed through the environment, so it never appears in shell history or process arguments of the host.
set -euo pipefail
cd "$(dirname "$0")/.."
read -rp "البريد الإلكتروني: " EMAIL
read -rp "الاسم: " NAME
read -rsp "كلمة المرور (12 حرفاً على الأقل): " PASS; echo
read -rsp "أعد كتابة كلمة المرور: " PASS2; echo
[ "$PASS" = "$PASS2" ] || { echo "كلمتا المرور غير متطابقتين."; exit 1; }
ROLE=${1:-owner}
ADMIN_EMAIL="$EMAIL" ADMIN_NAME="$NAME" ADMIN_PASSWORD="$PASS" ADMIN_ROLE="$ROLE" \
  docker compose exec -T -e ADMIN_EMAIL -e ADMIN_NAME -e ADMIN_PASSWORD -e ADMIN_ROLE api node apps/api/dist/scripts/create-admin.js
