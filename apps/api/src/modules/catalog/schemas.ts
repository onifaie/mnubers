import { z } from 'zod';

const money = z.coerce.number().min(0, 'لا يمكن أن يكون سالباً').max(9_999_999).multipleOf(0.01, 'منزلتان عشريتان كحد أقصى');
const url = z.string().trim().url('رابط غير صالح').max(500);
const optUrl = z.union([url, z.literal('').transform(() => null), z.null()]).optional();
const text = (max: number) => z.string().trim().min(1, 'حقل مطلوب').max(max);
const optText = (max: number) => z.union([z.string().trim().max(max), z.null()]).optional().transform((v) => (v === '' ? null : v));
export const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'رمز عملة من 3 أحرف').default('SAR');
export const durationUnit = z.enum(['day', 'month', 'year']);
const code = z.string().trim().regex(/^[a-z0-9_]{2,40}$/, 'أحرف إنجليزية صغيرة وأرقام و _ فقط');
export const uuid = z.string().uuid();

export const PlatformUpdate = z.object({
  display_name: text(120).optional(),
  internal_name: text(120).optional(),
  description: optText(2000),
  website_url: optUrl,
  login_url: optUrl,
  is_visible: z.boolean().optional(),
  is_enabled: z.boolean().optional(),
  sort_order: z.coerce.number().int().optional(),
  username_rule: z.string().trim().regex(/^[A-Za-z0-9_.{}-]{3,60}$/).refine((v) => v.includes('{telegram_user_id}'), 'يجب أن يحتوي على {telegram_user_id}').optional(),
}).strict();

export const PlatformCreate = z.object({
  code,
  display_name: text(120),
  internal_name: text(120),
  description: optText(2000),
  website_url: optUrl,
  login_url: optUrl,
}).strict();

export const ConnectionUpdate = z.object({
  base_url: optUrl,
  auth_type: z.enum(['api_key', 'hmac', 'oauth2', 'basic', 'none']).optional(),
  mode: z.enum(['api', 'manual']).optional(),
  capabilities: z.object({
    create: z.boolean(), find: z.boolean(), extend: z.boolean(), disable: z.boolean(), enable: z.boolean(), reset_password: z.boolean(),
  }).partial().optional(),
  // write-only. '' clears it, omitted keeps it.
  secret: z.string().max(4000).optional(),
}).strict();

export const PlanInput = z.object({
  name: text(120),
  description: optText(2000),
  duration_value: z.coerce.number().int().min(1, 'المدة يجب أن تكون 1 على الأقل').max(3650),
  duration_unit: durationUnit,
  price: money,
  currency,
  max_users: z.union([z.coerce.number().int().min(1), z.null()]).optional(),
  is_active: z.boolean().default(true),
  sort_order: z.coerce.number().int().default(0),
}).strict();
export const PlanUpdate = PlanInput.partial().strict();
export const PlanOrder = z.object({ ids: z.array(uuid).min(1) }).strict();

const productBase = {
  salla_product_id: z.coerce.number().int().positive('رقم منتج سلة غير صالح'),
  salla_variant_id: z.union([z.coerce.number().int().positive(), z.null()]).optional(),
  salla_url: optUrl,
  name_snapshot: optText(200),
  expected_price: money.optional(),
  currency,
  price_includes_vat: z.boolean().default(true),
  allow_coupons: z.boolean().default(false),
  min_paid_amount: z.union([money, z.null()]).optional(),
  is_active: z.boolean().default(true),
};

export const ProductInput = z.object({ ...productBase, service_id: uuid, plan_id: uuid }).strict();
export const ProductUpdate = z.object({ ...productBase, service_id: uuid, plan_id: uuid }).partial().strict();

export const BundleItem = z.object({
  service_id: uuid,
  plan_id: uuid,
  override_duration_value: z.union([z.coerce.number().int().min(1), z.null()]).optional(),
  override_duration_unit: z.union([durationUnit, z.null()]).optional(),
}).strict().refine((i) => (i.override_duration_value == null) === (i.override_duration_unit == null), 'حدد المدة والوحدة معاً أو اتركهما');

export const BundleInput = z.object({
  name: text(120),
  description: optText(2000),
  sort_order: z.coerce.number().int().default(0),
  is_active: z.boolean().default(true),
  product: z.object({ ...productBase, expected_price: money }).strict(),
  items: z.array(BundleItem).min(2, 'الباقة الشاملة تضم خدمتين على الأقل'),
}).strict();
export const BundleUpdate = z.object({
  name: text(120).optional(),
  description: optText(2000),
  sort_order: z.coerce.number().int().optional(),
  is_active: z.boolean().optional(),
  product: z.object(productBase).partial().strict().optional(),
  items: z.array(BundleItem).min(2).optional(),
}).strict();

export const TelegramServiceInput = z.object({
  code,
  display_name: text(120),
  description: optText(2000),
  is_visible: z.boolean().default(true),
  sort_order: z.coerce.number().int().default(0),
}).strict();
export const TelegramServiceUpdate = TelegramServiceInput.omit({ code: true }).partial().strict();

export const TelegramGroupInput = z.object({
  chat_id: z.string().trim().regex(/^-?\d{5,20}$/, 'معرّف المحادثة رقم مثل -1001234567890'),
  chat_type: z.enum(['group', 'supergroup', 'channel']),
  title: optText(200),
  is_active: z.boolean().default(true),
}).strict();
export const TelegramGroupUpdate = TelegramGroupInput.partial().strict();
