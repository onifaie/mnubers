#!/usr/bin/env bash
# First-time setup: creates .env with generated secrets, then builds and starts the stack.
# Run from the repository folder:  ./scripts/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

command -v docker >/dev/null || { echo "Docker غير مثبت. ثبّت Docker Desktop أولاً."; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker لا يعمل. افتح تطبيق Docker Desktop وانتظر حتى يكتمل تشغيله."; exit 1; }

if [ -f .env ]; then
  echo "الملف .env موجود مسبقاً، لن أغيّره."
else
  read -rp "نطاق لوحة التحكم (مثال: admin.example.com): " DOMAIN
  DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN%/}
  echo "طريقة الوصول من الإنترنت:"
  echo "  1) Cloudflare Tunnel (ماك ميني أو جهاز في المنزل)"
  echo "  2) Caddy (سيرفر VPS بعنوان IP عام)"
  read -rp "اختر 1 أو 2 [1]: " MODE
  PROFILE=tunnel; TOKEN=""
  if [ "${MODE:-1}" = "2" ]; then PROFILE=caddy; else
    read -rsp "الصق رمز Cloudflare Tunnel (لن يظهر أثناء اللصق): " TOKEN; echo
  fi
  umask 077
  cat > .env <<ENV
COMPOSE_PROFILES=$PROFILE
DOMAIN=$DOMAIN
ADMIN_ORIGIN=https://$DOMAIN
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
ENCRYPTION_KEY=$(openssl rand -base64 32)
ENCRYPTION_KEY_ID=k1
TUNNEL_TOKEN=$TOKEN
ENV
  echo
  echo "تم إنشاء .env بأسرار عشوائية."
  echo "مهم: احفظ نسخة من الملف .env في مدير كلمات المرور أو مكان آمن خارج الجهاز."
  echo "بدون ENCRYPTION_KEY لا يمكن قراءة المفاتيح المحفوظة في اللوحة."
fi

echo "جارٍ بناء النظام وتشغيله (أول مرة تأخذ عدة دقائق)..."
docker compose up -d --build

printf "انتظار جاهزية الخادم"
for _ in $(seq 1 60); do
  if curl -fsS http://localhost:8080/api/health >/dev/null 2>&1; then echo; echo "النظام يعمل."; break; fi
  printf "."; sleep 3
done
curl -fsS http://localhost:8080/api/health >/dev/null || { echo; echo "الخادم لم يبدأ. شغّل: docker compose logs api"; exit 1; }
echo "الخطوة التالية: ./scripts/create-owner.sh لإنشاء حساب المالك."
