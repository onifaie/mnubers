# منصة إدارة الاشتراكات المركزية

نظام مركزي واحد لإدارة اشتراكات المنصتين التحليليتين وقروبات Telegram: بوت Telegram للعميل، ومتجر سلة للدفع، ولوحة تحكم عربية للمدير.

وثيقة التحليل والتصميم (المرحلتان 1 و2): https://claude.ai/artifact/W98nBNQvv679A7t2kQUjVG

## البنية

| المجلد | المحتوى |
|---|---|
| `apps/api` | الخادم: NestJS + TypeScript + Kysely + PostgreSQL |
| `apps/admin` | لوحة المدير: React + TypeScript + Tailwind، عربية RTL بخط Cairo |
| `db/migrations` | ترحيلات قاعدة البيانات بترتيب الاسم، كل ملف يُطبَّق مرة واحدة |
| `deploy` | إعداد Nginx وCaddy (HTTPS تلقائي) |
| `scripts` | سكربتات التثبيت والنسخ الاحتياطي والتحديث |
| `docs` | تقارير المراحل ومواصفات API المطلوبة من المنصات |

قاعدة ثابتة: أسماء المنصات والباقات والأسعار والمدد كلها في قاعدة البيانات. المنصة تُعرَّف بمعرّف ثابت (`platform_1`، `platform_2`) والاسم الظاهر يتغير من اللوحة.

## التشغيل المحلي

```bash
npm install
docker compose -f docker-compose.dev.yml up -d          # PostgreSQL + Redis
cp .env.example apps/api/.env                            # ثم عدّل القيم
export DATABASE_URL=postgres://mnubers:mnubers@localhost:5432/mnubers
export JWT_SECRET=$(openssl rand -hex 32) ENCRYPTION_KEY=$(openssl rand -base64 32)
npm run migrate
ADMIN_EMAIL=you@example.com ADMIN_NAME="المدير" ADMIN_PASSWORD='كلمة-مرور-طويلة' npm -w apps/api run seed:admin
npm run dev:api      # http://localhost:3000
npm run dev:admin    # http://localhost:5173
```

## الاختبارات

```bash
createdb mnubers_test
TEST_DATABASE_URL=postgres://.../mnubers_test npm test
```

تعمل الاختبارات على قاعدة PostgreSQL حقيقية، ولا تستخدم بيانات وهمية.

## النشر

- **على Mac mini أو جهاز في المنزل:** اتبع [docs/install-mac.md](docs/install-mac.md) (Cloudflare Tunnel، بدون فتح منافذ).
- **على سيرفر VPS:** نفس الخطوات، مع اختيار Caddy في `./scripts/setup.sh` وتوجيه الدومين إلى عنوان السيرفر.

السكربتات في `scripts/`: `setup.sh` (أول تشغيل)، `create-owner.sh`، `backup.sh`، `restore.sh`، `update.sh`، `install-mac-backup.sh`.
الترحيلات تُطبَّق تلقائياً عند كل تشغيل للخادم.

## الأدوار

| الدور | الصلاحيات |
|---|---|
| owner | كل شيء، بما فيه أسرار API للمنصات |
| manager | إدارة المنصات والباقات والمنتجات وTelegram وقراءة السجل |
| support / viewer | قراءة فقط |
