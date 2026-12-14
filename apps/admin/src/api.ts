export interface FieldError { path: string; message: string }

export class ApiError extends Error {
  constructor(public status: number, message: string, public errors: FieldError[] = []) {
    super(message);
  }
  field(name: string) {
    return this.errors.find((e) => e.path === name)?.message;
  }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`/api${url}`, {
    method,
    credentials: 'include',
    headers: body && !isForm ? { 'Content-Type': 'application/json' } : undefined,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth/')) window.dispatchEvent(new Event('session-expired'));
    throw new ApiError(res.status, data.message ?? 'تعذّر تنفيذ الطلب', data.errors ?? []);
  }
  return data as T;
}

export const api = {
  get: <T>(u: string) => call<T>('GET', u),
  post: <T>(u: string, b?: unknown) => call<T>('POST', u, b ?? {}),
  patch: <T>(u: string, b: unknown) => call<T>('PATCH', u, b),
  put: <T>(u: string, b: unknown) => call<T>('PUT', u, b),
  del: <T>(u: string) => call<T>('DELETE', u),
};

// ---- types mirrored from the API ----
export type DurationUnit = 'day' | 'month' | 'year';
export interface Admin { id: string; email: string; name: string; role: string; permissions: string[] }
export interface Platform {
  id: string; code: string; display_name: string; description: string | null; is_visible: boolean; sort_order: number;
  adapter_key: string; internal_name: string; logo_path: string | null; website_url: string | null; login_url: string | null;
  is_enabled: boolean; username_rule: string; api_mode: 'api' | 'manual'; last_health_ok: boolean | null;
  stats: { subscribers: number; active_subscriptions: number; expiring_soon: number; expired_subscriptions: number; suspended_subscriptions: number; active_accounts: number; plans_count: number };
}
export interface Connection {
  base_url: string | null; auth_type: string; mode: 'api' | 'manual'; capabilities: Record<string, boolean>; has_secret: boolean;
  last_health_at: string | null; last_health_ok: boolean | null;
}
export interface Plan {
  id: string; service_id: string; name: string; description: string | null; duration_value: number; duration_unit: DurationUnit;
  price: string; currency: string; max_users: number | null; is_active: boolean; sort_order: number; archived_at: string | null;
  active_subscriptions: number; products_count: number;
}
export interface ServiceRef { id: string; code: string; type: 'telegram' | 'analytical_platform'; display_name: string }
export interface TelegramGroup { id: string; chat_id: string; chat_type: 'group' | 'supergroup' | 'channel'; title: string | null; bot_is_admin: boolean; bot_rights_ok: boolean; is_active: boolean }
export interface TelegramService { id: string; code: string; display_name: string; description: string | null; is_visible: boolean; sort_order: number; plans_count: number; active_subscriptions: number; groups: TelegramGroup[] }
export interface Product {
  id: string; salla_product_id: string; salla_variant_id: string | null; salla_url: string | null; name_snapshot: string | null; kind: 'single' | 'bundle';
  expected_price: string; currency: string; price_includes_vat: boolean; allow_coupons: boolean; min_paid_amount: string | null; is_active: boolean;
  service_id: string | null; plan_id: string | null; service_name: string | null; service_type: string | null; plan_name: string | null; plan_price: string | null; bundle_name: string | null;
}
export interface BundleItem { service_id: string; plan_id: string; override_duration_value: number | null; override_duration_unit: DurationUnit | null; service_name?: string; plan_name?: string; duration_value?: number; duration_unit?: DurationUnit }
export interface Bundle {
  id: string; name: string; description: string | null; is_active: boolean; sort_order: number; product_id: string;
  salla_product_id: string; salla_variant_id: string | null; salla_url: string | null; expected_price: string; currency: string; allow_coupons: boolean; min_paid_amount: string | null; price_includes_vat: boolean;
  items: BundleItem[];
}
export interface AuditRow { id: string; action: string; entity_type: string; entity_id: string | null; before: unknown; after: unknown; created_at: string; admin_name: string | null; actor: string }

export const UNIT: Record<DurationUnit, [string, string, string]> = {
  day: ['يوم', 'يومان', 'أيام'],
  month: ['شهر', 'شهران', 'أشهر'],
  year: ['سنة', 'سنتان', 'سنوات'],
};
export function duration(v: number, u: DurationUnit) {
  const [one, two, many] = UNIT[u];
  if (v === 1) return one;
  if (v === 2) return two;
  return `${v} ${v <= 10 ? many : one}`;
}
export function money(v: string | number, c = 'SAR') {
  return `${Number(v).toLocaleString('ar-SA-u-nu-latn', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${c === 'SAR' ? 'ر.س' : c}`;
}

export interface SecretStatus { key: string; group: 'telegram' | 'salla'; label: string; hint: string; can_generate: boolean; is_set: boolean; last4: string | null; updated_at: string | null }
export interface SettingRow { key: string; label: string; value: unknown; updated_at: string | null }
export type SubStatus = 'pending' | 'active' | 'suspended' | 'expired' | 'cancelled' | 'refunded';
export type AccountStatus = 'provisioning' | 'active' | 'disabled' | 'failed' | 'manual_pending';
export interface UserRow { id: string; telegram_user_id: string; telegram_username: string | null; first_name: string | null; last_name: string | null; email: string | null; phone_e164: string | null; status: 'active' | 'blocked'; registered_at: string; last_seen_at: string | null; active_subscriptions: number }
export interface UserProfile {
  user: UserRow & { blocked_reason: string | null; phone_verified_at: string | null; language_code: string | null };
  subscriptions: { id: string; service_id: string; service_name: string; service_type: string; plan_name_snapshot: string; status: SubStatus; starts_at: string | null; ends_at: string | null; remaining_days: number | null }[];
  accounts: { id: string; service_id: string; service_name: string; username: string; status: AccountStatus; access_until: string | null; last_error: string | null }[];
  orders: { id: string; salla_order_id: string; reference_id: string | null; grand_total: string | null; currency: string | null; processing: string; created_at: string }[];
  memberships: { id: string; title: string | null; chat_type: string; status: string; joined_at: string | null }[];
}
export interface AccountRow { id: string; username: string; status: AccountStatus; access_until: string | null; external_account_id: string | null; last_error: string | null; created_at: string; user_id: string; telegram_user_id: string; telegram_username: string | null; first_name: string | null; last_name: string | null; subscription_status: SubStatus | null; starts_at: string | null; ends_at: string | null }
export interface TaskRow { id: string; kind: string; status: string; payload: { username?: string; access_until?: string | null; reason?: string }; created_at: string; completed_at: string | null; note: string | null; account_id: string | null; service_id: string | null; service_name: string | null; username: string | null; telegram_user_id: string | null; telegram_username: string | null; first_name: string | null }

export const SUB_STATUS: Record<SubStatus, [string, 'green' | 'orange' | 'red' | 'gray' | 'blue']> = {
  pending: ['بانتظار التفعيل', 'blue'], active: ['نشط', 'green'], suspended: ['موقوف', 'gray'], expired: ['منتهٍ', 'red'], cancelled: ['ملغى', 'red'], refunded: ['مسترجع', 'orange'],
};
export const ACC_STATUS: Record<AccountStatus, [string, 'green' | 'orange' | 'red' | 'gray' | 'blue']> = {
  provisioning: ['قيد الإنشاء', 'blue'], active: ['نشط', 'green'], disabled: ['معطّل', 'gray'], failed: ['فشل الإنشاء', 'red'], manual_pending: ['بانتظار إجراء يدوي', 'orange'],
};
export function date(v: string | null) {
  return v ? new Date(v).toLocaleDateString('ar-SA-u-nu-latn-ca-gregory', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
}
export function fullName(u: { first_name: string | null; last_name?: string | null }) {
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || 'بدون اسم';
}
