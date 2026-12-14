import { useQuery } from '@tanstack/react-query';
import { api, type AuditRow } from '../api';
import { ErrorBox, Loading, PageHeader, Table } from '../components/ui';

const ACTIONS: Record<string, string> = {
  'admin.login': 'تسجيل دخول', 'platform.update': 'تعديل منصة', 'platform.create': 'إضافة منصة', 'platform.logo': 'تغيير شعار', 'platform.connection.update': 'تعديل إعدادات API',
  'plan.create': 'إضافة باقة', 'plan.update': 'تعديل باقة', 'plan.archive': 'أرشفة باقة', 'plan.restore': 'استعادة باقة', 'plan.reorder': 'ترتيب الباقات',
  'product.create': 'ربط منتج سلة', 'product.update': 'تعديل منتج', 'product.archive': 'أرشفة منتج', 'bundle.create': 'إضافة باقة شاملة', 'bundle.update': 'تعديل باقة شاملة', 'bundle.archive': 'أرشفة باقة شاملة',
  'settings.secret.set': 'حفظ مفتاح تكامل', 'settings.secret.generate': 'توليد مفتاح', 'settings.secret.clear': 'حذف مفتاح', 'settings.update': 'تعديل إعداد',
  'user.block': 'حظر عميل', 'user.unblock': 'إلغاء حظر عميل', 'account.ensure': 'إنشاء أو تمديد حساب', 'account.disable': 'تعطيل حساب', 'account.enable': 'تفعيل حساب',
  'account.reset_password': 'كلمة مرور مؤقتة جديدة', 'account.reveal_password': 'عرض كلمة مرور مؤقتة', 'task.complete': 'إكمال مهمة يدوية',
  'telegram.bot.connect': 'ربط البوت',
  'telegram.service.create': 'إضافة خدمة Telegram', 'telegram.service.update': 'تعديل خدمة Telegram', 'telegram.group.create': 'إضافة قروب', 'telegram.group.update': 'تعديل قروب', 'telegram.group.archive': 'إزالة قروب',
};

function diff(before: unknown, after: unknown) {
  if (!after || typeof after !== 'object' || Array.isArray(after)) return null;
  const b = (before ?? {}) as Record<string, unknown>;
  return Object.entries(after as Record<string, unknown>)
    .filter(([k, v]) => JSON.stringify(b[k]) !== JSON.stringify(v) && !['updated_at', 'created_at', 'id'].includes(k))
    .slice(0, 6)
    .map(([k, v]) => (
      <div key={k} className="text-xs"><span className="font-mono" dir="ltr">{k}</span>: {k in b && <><s className="text-red-700">{String(b[k] ?? '—')}</s> ← </>}<span className="text-green-800">{typeof v === 'object' ? JSON.stringify(v) : String(v ?? '—')}</span></div>
    ));
}

export function Audit() {
  const q = useQuery({ queryKey: ['audit'], queryFn: () => api.get<AuditRow[]>('/audit?limit=200') });
  if (q.isLoading) return <Loading />;
  return (
    <>
      <PageHeader title="سجل العمليات" subtitle="كل عملية إدارية مسجلة مع المدير والوقت والقيم قبل التعديل وبعده. لا يمكن تعديل السجل أو حذفه." />
      <ErrorBox error={q.error} />
      <Table head={['الوقت', 'المدير', 'العملية', 'التفاصيل']}>
        {q.data?.map((r) => (
          <tr key={r.id} className="align-top">
            <td className="whitespace-nowrap px-4 py-3 text-xs">{new Date(r.created_at).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' })}</td>
            <td className="px-4 py-3">{r.admin_name ?? 'النظام'}</td>
            <td className="px-4 py-3 font-bold">{ACTIONS[r.action] ?? r.action}</td>
            <td className="px-4 py-3">{diff(r.before, r.after)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
