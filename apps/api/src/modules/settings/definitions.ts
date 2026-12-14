import { z } from 'zod';

/** Secrets the owner enters in the dashboard. Stored encrypted; the API only ever says whether one is set. */
export const SECRET_DEFS = [
  { key: 'telegram.bot_token', group: 'telegram', label: 'Token بوت Telegram', hint: 'من BotFather، بالشكل 123456:ABC...', pattern: /^\d{5,}:[A-Za-z0-9_-]{30,}$/, generate: false },
  { key: 'telegram.webhook_secret', group: 'telegram', label: 'سر Webhook البوت', hint: 'يُولَّد تلقائياً، ويتحقق به الخادم أن الرسائل من Telegram', pattern: /^[A-Za-z0-9_-]{16,256}$/, generate: true },
  { key: 'salla.webhook_secret', group: 'salla', label: 'سر Webhook سلة', hint: 'من إعدادات تطبيق سلة (Webhook Secret)', pattern: /^.{8,512}$/, generate: false },
  { key: 'salla.client_id', group: 'salla', label: 'Client ID لتطبيق سلة', hint: 'من بوابة شركاء سلة', pattern: /^.{4,256}$/, generate: false },
  { key: 'salla.client_secret', group: 'salla', label: 'Client Secret لتطبيق سلة', hint: 'من بوابة شركاء سلة', pattern: /^.{4,512}$/, generate: false },
] as const;
export type SecretKey = (typeof SECRET_DEFS)[number]['key'];

/** Plain (non-secret) settings editable from the dashboard. */
export const SETTING_DEFS = {
  'app.public_url': { label: 'الرابط العام للنظام (لاستقبال Webhooks)', schema: z.string().trim().url('رابط غير صالح').refine((v) => v.startsWith('https://'), 'يجب أن يبدأ بـ https://').transform((v) => v.replace(/\/+$/, '')) },
  'telegram.bot_username': { label: 'اسم مستخدم البوت', schema: z.string().trim().regex(/^@?[A-Za-z0-9_]{5,32}$/, 'اسم مستخدم غير صالح').transform((v) => v.replace(/^@/, '')) },
  'salla.store_url': { label: 'رابط متجر سلة', schema: z.string().trim().url('رابط غير صالح') },
  'salla.telegram_id_option_names': { label: 'أسماء حقل معرّف Telegram في منتجات سلة', schema: z.array(z.string().trim().min(1).max(80)).min(1).max(10) },
  'salla.paid_status_slugs': { label: 'حالات الطلب التي تعني «مدفوع»', schema: z.array(z.string().trim().regex(/^[a-z_]{3,40}$/)).min(1).max(10) },
  'purchase.session_ttl_minutes': { label: 'مدة صلاحية جلسة الشراء بالدقائق', schema: z.coerce.number().int().min(10).max(1440) },
  'credentials.ttl_hours': { label: 'مدة الاحتفاظ بكلمة المرور المؤقتة بالساعات', schema: z.coerce.number().int().min(1).max(72) },
  'support.contact': { label: 'وسيلة التواصل مع الدعم الفني', schema: z.string().trim().min(2).max(200) },
} as const;
export type SettingKey = keyof typeof SETTING_DEFS;
