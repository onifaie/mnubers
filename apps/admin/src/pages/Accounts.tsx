import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ACC_STATUS, api, ApiError, date, fullName, SUB_STATUS, type AccountRow, type AccountStatus, type Platform } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Table, Textarea, useToast } from '../components/ui';

/** Accounts of one platform. */
export function Accounts() {
  const { serviceId } = useParams();
  const [status, setStatus] = useState<AccountStatus | ''>('');
  const [q, setQ] = useState('');
  const platform = useQuery({ queryKey: ['platform', serviceId], queryFn: () => api.get<Platform>(`/platforms/${serviceId}`) });
  const r = useQuery({
    queryKey: ['accounts', serviceId, status, q],
    queryFn: () => api.get<{ rows: AccountRow[]; counts: Partial<Record<AccountStatus, number>> }>(`/platforms/${serviceId}/accounts?${new URLSearchParams({ ...(status && { status }), ...(q && { q }) })}`),
    placeholderData: keepPreviousData,
  });
  if (platform.isLoading) return <Loading />;
  const counts = r.data?.counts ?? {};
  return (
    <>
      <PageHeader title={`حسابات ${platform.data?.display_name ?? ''}`} subtitle="حساب واحد لكل عميل في هذه المنصة، مستقل عن المنصة الأخرى." />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {(Object.keys(ACC_STATUS) as AccountStatus[]).map((s) => (
          <button key={s} onClick={() => setStatus(status === s ? '' : s)} className={`rounded-xl border bg-white px-3 py-2 text-start ${status === s ? 'border-brand ring-2 ring-blue-100' : 'border-slate-200'}`}>
            <p className="text-xs font-semibold text-slate-500">{ACC_STATUS[s][0]}</p>
            <p className="text-2xl font-extrabold">{counts[s] ?? 0}</p>
          </button>
        ))}
      </div>
      <div className="mb-4 max-w-md"><Input type="search" placeholder="اسم المستخدم في المنصة أو @Telegram أو المعرّف" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <ErrorBox error={r.error} />
      {r.data?.rows.length === 0 ? <Empty title="لا توجد حسابات" /> : (
        <Table head={['العميل', 'اسم المستخدم', 'حالة الحساب', 'الاشتراك', 'من', 'إلى', '']}>
          {r.data?.rows.map((a) => (
            <tr key={a.id}>
              <td className="px-4 py-3"><Link className="font-bold text-brand" to={`/users/${a.user_id}`}>{fullName(a)}</Link><p className="text-xs text-slate-500" dir="ltr">{a.telegram_user_id}</p></td>
              <td className="px-4 py-3 font-mono" dir="ltr">{a.username}</td>
              <td className="px-4 py-3"><Badge tone={ACC_STATUS[a.status][1]}>{ACC_STATUS[a.status][0]}</Badge></td>
              <td className="px-4 py-3">{a.subscription_status ? <Badge tone={SUB_STATUS[a.subscription_status][1]}>{SUB_STATUS[a.subscription_status][0]}</Badge> : '—'}</td>
              <td className="px-4 py-3">{date(a.starts_at)}</td>
              <td className="px-4 py-3">{date(a.ends_at)}</td>
              <td className="px-4 py-3"><Link className="text-brand" to={`/accounts/${a.id}`}>التفاصيل</Link></td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

interface AccountDetailData {
  account: { id: string; service_id: string; user_id: string; username: string; status: AccountStatus; external_account_id: string | null; access_until: string | null; must_change_password: boolean; last_error: string | null; created_at: string };
  tasks: { id: string; kind: string; status: string; created_at: string; completed_at: string | null; note: string | null }[];
  history: { id: string; action: string; after: Record<string, unknown> | null; created_at: string; admin_name: string | null }[];
  temporary_password: { expires_at: string; delivered_at: string | null; reveal_count: number } | null;
}
const KIND: Record<string, string> = { 'platform.create': 'إنشاء الحساب', 'platform.extend': 'تمديد الاشتراك', 'platform.disable': 'تعطيل الحساب', 'platform.enable': 'إعادة تفعيل الحساب', 'platform.reset_password': 'تعيين كلمة مرور جديدة' };
const ACTION: Record<string, string> = { 'account.ensure': 'إنشاء أو تمديد', 'account.disable': 'تعطيل', 'account.enable': 'تفعيل', 'account.reset_password': 'إعادة تعيين كلمة المرور', 'account.reveal_password': 'عرض كلمة المرور المؤقتة', 'task.complete': 'إكمال مهمة يدوية' };

export function AccountDetail() {
  const { id } = useParams();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [action, setAction] = useState<'disable' | 'enable' | null>(null);
  const [reason, setReason] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['account', id], queryFn: () => api.get<AccountDetailData>(`/platform-accounts/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['account', id] }); qc.invalidateQueries({ queryKey: ['accounts'] }); qc.invalidateQueries({ queryKey: ['tasks'] }); };
  const status = useMutation({
    mutationFn: () => api.post<{ outcome: string }>(`/platform-accounts/${id}/${action}`, { reason }),
    onSuccess: (r) => { refresh(); setAction(null); setReason(''); toast(r.outcome === 'manual_pending' ? 'سُجّل الإجراء، ونُفّذ لدينا. نفّذه يدوياً في المنصة من صفحة المهام.' : 'تم'); },
  });
  const reset = useMutation({ mutationFn: () => api.post<{ outcome: string }>(`/platform-accounts/${id}/reset-password`), onSuccess: () => { refresh(); toast('أُنشئت كلمة مرور مؤقتة جديدة'); } });
  const reveal = useMutation({ mutationFn: () => api.post<{ password: string }>(`/platform-accounts/${id}/reveal-password`), onSuccess: (r) => setRevealed(r.password), onError: (e) => toast((e as Error).message, 'error') });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { account: a, tasks, history, temporary_password: tp } = q.data!;
  return (
    <>
      <PageHeader title={<span dir="ltr">{a.username}</span>} subtitle="حساب منصة تحليلية"
        actions={can('accounts.write') && (
          <>
            {a.status === 'disabled' ? <Button onClick={() => setAction('enable')}>إعادة التفعيل</Button> : <Button variant="danger" onClick={() => setAction('disable')}>تعطيل الحساب</Button>}
            <Button variant="secondary" loading={reset.isPending} onClick={() => reset.mutate()}>كلمة مرور مؤقتة جديدة</Button>
          </>
        )} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <dl className="space-y-2 text-sm">
            {[
              ['الحالة', <Badge key="s" tone={ACC_STATUS[a.status][1]}>{ACC_STATUS[a.status][0]}</Badge>],
              ['رقم الحساب في المنصة', a.external_account_id ?? '—'],
              ['الوصول حتى', date(a.access_until)],
              ['تغيير كلمة المرور عند أول دخول', a.must_change_password ? 'نعم' : 'لا'],
              ['أُنشئ', date(a.created_at)],
            ].map(([k, v], i) => <div key={i} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="font-semibold">{v}</dd></div>)}
          </dl>
          {a.last_error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800" dir="ltr">{a.last_error}</p>}
          <Link to={`/users/${a.user_id}`} className="mt-4 inline-block text-sm text-brand">ملف العميل</Link>
        </Card>
        <Card>
          <h2 className="mb-2 font-extrabold text-navy-900">كلمة المرور المؤقتة</h2>
          {tp ? (
            <>
              <p className="text-sm">صالحة حتى {date(tp.expires_at)} · {tp.delivered_at ? 'سُلّمت للعميل' : 'لم تُسلَّم بعد'} · عُرضت {tp.reveal_count} مرة</p>
              <p className="mt-1 text-xs text-slate-500">تُحذف تلقائياً بعد انتهاء صلاحيتها. كل عرض مسجّل في سجل العمليات.</p>
              {can('credentials.reveal') && (revealed
                ? <p className="mt-3 rounded-lg bg-slate-100 px-3 py-2 font-mono text-lg" dir="ltr">{revealed}</p>
                : <Button variant="secondary" className="mt-3" loading={reveal.isPending} onClick={() => reveal.mutate()}>عرض كلمة المرور</Button>)}
            </>
          ) : <p className="text-sm text-slate-500">لا توجد كلمة مرور مؤقتة صالحة.</p>}
        </Card>
        <Card>
          <h2 className="mb-2 font-extrabold text-navy-900">المهام اليدوية</h2>
          {tasks.length === 0 ? <p className="text-sm text-slate-500">لا توجد.</p> : tasks.map((t) => (
            <p key={t.id} className="flex justify-between py-1 text-sm"><span>{KIND[t.kind] ?? t.kind}</span><span>{t.status === 'done' ? <Badge tone="green">منجزة</Badge> : <Badge tone="orange">مفتوحة</Badge>}</span></p>
          ))}
        </Card>
        <Card>
          <h2 className="mb-2 font-extrabold text-navy-900">سجل العمليات</h2>
          {history.length === 0 ? <p className="text-sm text-slate-500">لا توجد.</p> : history.map((h) => (
            <p key={h.id} className="py-1 text-sm">{ACTION[h.action] ?? h.action} · {h.admin_name ?? 'النظام'} · {date(h.created_at)}{typeof h.after?.reason === 'string' && ` · ${h.after.reason}`}</p>
          ))}
        </Card>
      </div>
      <Modal open={!!action} title={action === 'disable' ? 'تعطيل الحساب' : 'إعادة تفعيل الحساب'} onClose={() => setAction(null)}
        footer={<><Button variant={action === 'disable' ? 'danger' : 'primary'} loading={status.isPending} disabled={reason.trim().length < 3} onClick={() => status.mutate()}>تأكيد</Button><Button variant="secondary" onClick={() => setAction(null)}>إلغاء</Button></>}>
        <p className="mb-3 text-sm text-slate-600">يؤثر على هذه المنصة فقط. الاشتراك نفسه لا يتغير؛ الإيقاف المؤقت للاشتراك مع حفظ الأيام يأتي في المرحلة 9.</p>
        <Field label="السبب"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorBox error={status.error} />
      </Modal>
    </>
  );
}

export function Tasks() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [done, setDone] = useState(false);
  const [completing, setCompleting] = useState<string | null>(null);
  const [form, setForm] = useState({ external_account_id: '', note: '' });
  const q = useQuery({ queryKey: ['tasks', done], queryFn: () => api.get<import('../api').TaskRow[]>(`/tasks?status=${done ? 'done' : 'open'}`) });
  const task = q.data?.find((t) => t.id === completing);
  const m = useMutation({
    mutationFn: () => api.post(`/tasks/${completing}/complete`, { ...(form.external_account_id && { external_account_id: form.external_account_id }), ...(form.note && { note: form.note }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tasks'] }); setCompleting(null); setForm({ external_account_id: '', note: '' }); toast('أُنجزت المهمة'); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <>
      <PageHeader title="المهام اليدوية" subtitle="المنصة التي لا تملك API بعد: نفّذ الإجراء في المنصة يدوياً ثم أكّده هنا."
        actions={<Select value={done ? 'done' : 'open'} onChange={(e) => setDone(e.target.value === 'done')} className="w-40"><option value="open">المفتوحة</option><option value="done">المنجزة</option></Select>} />
      <ErrorBox error={q.error} />
      {q.isLoading ? <Loading /> : q.data?.length === 0 ? <Empty title={done ? 'لا توجد مهام منجزة' : 'لا توجد مهام مفتوحة'} /> : (
        <Table head={['المهمة', 'المنصة', 'العميل', 'اسم المستخدم', 'حتى', 'أُنشئت', '']}>
          {q.data?.map((t) => (
            <tr key={t.id}>
              <td className="px-4 py-3 font-bold">{KIND[t.kind] ?? t.kind}{t.payload.reason && <p className="text-xs font-normal text-slate-500">{t.payload.reason}</p>}</td>
              <td className="px-4 py-3">{t.service_name}</td>
              <td className="px-4 py-3">{t.first_name ?? '—'}<p className="text-xs text-slate-500" dir="ltr">{t.telegram_user_id}</p></td>
              <td className="px-4 py-3 font-mono" dir="ltr">{t.username}</td>
              <td className="px-4 py-3">{date(t.payload.access_until ?? null)}</td>
              <td className="px-4 py-3">{date(t.created_at)}</td>
              <td className="px-4 py-3">
                {t.account_id && <Link className="text-brand" to={`/accounts/${t.account_id}`}>الحساب</Link>}
                {!done && can('tasks.write') && <Button variant="ghost" onClick={() => setCompleting(t.id)}>تم التنفيذ</Button>}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Modal open={!!completing} title={`تأكيد: ${task ? KIND[task.kind] ?? task.kind : ''}`} onClose={() => setCompleting(null)}
        footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>تأكيد التنفيذ</Button><Button variant="secondary" onClick={() => setCompleting(null)}>إلغاء</Button></>}>
        <div className="space-y-4">
          <ErrorBox error={m.error} />
          {task?.kind === 'platform.create' && (
            <Field label="رقم الحساب في المنصة" hint="المعرّف الذي أعطته المنصة للحساب الجديد" error={err?.field('external_account_id')}>
              <Input dir="ltr" value={form.external_account_id} onChange={(e) => setForm({ ...form, external_account_id: e.target.value })} />
            </Field>
          )}
          <Field label="ملاحظة (اختياري)"><Textarea value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}
