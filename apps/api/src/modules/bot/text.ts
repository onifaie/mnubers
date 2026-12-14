/** Customer-facing wording, Arabic, kept in one place. */
export const UNIT: Record<string, [string, string, string]> = { day: ['يوم', 'يومان', 'أيام'], month: ['شهر', 'شهران', 'أشهر'], year: ['سنة', 'سنتان', 'سنوات'] };
export function duration(v: number, u: string) {
  const [one, two, many] = UNIT[u] ?? [u, u, u];
  return v === 1 ? one : v === 2 ? two : `${v} ${v <= 10 ? many : one}`;
}
export function money(v: string | number, c = 'SAR') {
  const n = Number(v);
  return `${Number.isInteger(n) ? n : n.toFixed(2)} ${c === 'SAR' ? 'ريال' : c}`;
}
export function day(d: Date | string | null) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('ar-SA-u-nu-latn-ca-gregory', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Riyadh' });
}
export function daysLeft(end: Date | string | null) {
  if (!end) return null;
  return Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 86400_000));
}
export const STATUS: Record<string, string> = {
  pending: '⏳ بانتظار التفعيل', active: '✅ نشط', suspended: '⏸ موقوف مؤقتاً', expired: '⛔ منتهٍ', cancelled: '⛔ ملغى', refunded: '↩️ مسترجع',
};
export const ACC: Record<string, string> = {
  provisioning: '⏳ قيد الإنشاء', active: '✅ نشط', disabled: '⏸ معطّل', failed: '⏳ قيد الإنشاء', manual_pending: '⏳ قيد التجهيز',
};
export const MENU = {
  platforms: '📊 اشتراكات المنصات',
  telegram: '💬 اشتراكات قروبات Telegram',
  bundles: '⭐ باقات VIP الشاملة',
  mine: '📋 خدماتي واشتراكاتي',
  accounts: '🔑 بيانات حساباتي',
  renew: '🔄 تجديد اشتراكي',
  support: '🛟 الدعم الفني',
  back: '« القائمة الرئيسية',
};
