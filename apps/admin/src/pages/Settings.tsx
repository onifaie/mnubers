import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, date, type SecretStatus, type SettingRow } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Card, Confirm, ErrorBox, Field, Input, Loading, PageHeader, useToast } from '../components/ui';

const GROUPS = { telegram: 'بوت Telegram', salla: 'متجر سلة' } as const;

export function Settings() {
  const secrets = useQuery({ queryKey: ['secrets'], queryFn: () => api.get<SecretStatus[]>('/settings/integrations') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingRow[]>('/settings') });
  if (secrets.isLoading || settings.isLoading) return <Loading />;
  return (
    <>
      <PageHeader title="الإعدادات والتكامل" subtitle="المفاتيح تُحفظ مشفّرة ولا تُعرض مرة أخرى بعد حفظها، ويظهر منها آخر 4 أحرف فقط. مفاتيح كل منصة تحليلية في بطاقتها بصفحة المنصات." />
      <ErrorBox error={secrets.error ?? settings.error} />
      <div className="grid gap-6 lg:grid-cols-2">
        {(Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map((g) => (
          <Card key={g}>
            <h2 className="mb-4 text-lg font-extrabold text-navy-900">{GROUPS[g]}</h2>
            <div className="space-y-4">
              {g === 'telegram' && <BotStatus />}
              {secrets.data?.filter((s) => s.group === g).map((s) => <SecretRow key={s.key} s={s} />)}
            </div>
          </Card>
        ))}
      </div>
      <Card className="mt-6">
        <h2 className="mb-4 text-lg font-extrabold text-navy-900">إعدادات عامة</h2>
        <div className="grid gap-4 md:grid-cols-2">{settings.data?.map((s) => <SettingField key={s.key} s={s} />)}</div>
      </Card>
    </>
  );
}

function SecretRow({ s }: { s: SecretStatus }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState('');
  const [clearing, setClearing] = useState(false);
  const done = (msg: string) => { qc.invalidateQueries({ queryKey: ['secrets'] }); setValue(''); setClearing(false); toast(msg); };
  const save = useMutation({ mutationFn: () => api.put(`/settings/integrations/${s.key}`, { value }), onSuccess: () => done('تم حفظ المفتاح') });
  const gen = useMutation({ mutationFn: () => api.post(`/settings/integrations/${s.key}/generate`), onSuccess: () => done('تم توليد مفتاح جديد') });
  const clear = useMutation({ mutationFn: () => api.del(`/settings/integrations/${s.key}`), onSuccess: () => done('تم حذف المفتاح') });
  const err = save.error instanceof ApiError ? save.error : undefined;
  const editable = can('settings.secrets');
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold">{s.label}</p>
        {s.is_set ? <Badge tone="green">محفوظ · ينتهي بـ <span dir="ltr" className="font-mono">{s.last4}</span></Badge> : <Badge tone="orange">غير مُدخل</Badge>}
      </div>
      <p className="mb-3 text-xs text-slate-500">{s.hint}{s.updated_at && ` · آخر تحديث ${date(s.updated_at)}`}</p>
      {editable && (
        <div className="flex flex-wrap gap-2">
          {!s.can_generate && (
            <>
              <Field label="" error={err?.field('value')}>
                <Input dir="ltr" type="password" autoComplete="off" placeholder={s.is_set ? 'أدخل قيمة جديدة للاستبدال' : 'الصق المفتاح هنا'} value={value} onChange={(e) => setValue(e.target.value)} className="min-w-64" />
              </Field>
              <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!value}>حفظ</Button>
            </>
          )}
          {s.can_generate && <Button variant="secondary" onClick={() => gen.mutate()} loading={gen.isPending}>{s.is_set ? 'توليد مفتاح جديد' : 'توليد'}</Button>}
          {s.is_set && <Button variant="ghost" onClick={() => setClearing(true)}>حذف</Button>}
        </div>
      )}
      <Confirm open={clearing} title="حذف المفتاح" danger confirmLabel="حذف" loading={clear.isPending}
        message="سيتوقف الجزء المرتبط بهذا المفتاح عن العمل حتى تُدخل مفتاحاً جديداً." onConfirm={() => clear.mutate()} onClose={() => setClearing(false)} />
    </div>
  );
}

function SettingField({ s }: { s: SettingRow }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const isList = Array.isArray(s.value) || s.key.endsWith('_names') || s.key.endsWith('_slugs');
  const initial = s.value == null ? '' : Array.isArray(s.value) ? s.value.join('، ') : String(s.value);
  const [v, setV] = useState(initial);
  const m = useMutation({
    mutationFn: () => api.put(`/settings/${s.key}`, { value: isList ? v.split(/[،,]/).map((x) => x.trim()).filter(Boolean) : v }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); toast('تم الحفظ'); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <div className="flex items-end gap-2">
      <div className="flex-1">
        <Field label={s.label} error={err?.field('value') ?? (m.error && !err ? (m.error as Error).message : undefined)} hint={isList ? 'افصل بين القيم بفاصلة' : undefined}>
          <Input value={v} onChange={(e) => setV(e.target.value)} disabled={!can('settings.write')} />
        </Field>
      </div>
      {can('settings.write') && <Button variant="secondary" onClick={() => m.mutate()} loading={m.isPending} disabled={v === initial}>حفظ</Button>}
    </div>
  );
}

interface BotState {
  configured: boolean; reason?: 'token_missing' | 'token_invalid' | 'unreachable'; error?: string;
  bot?: { username: string; name: string };
  webhook?: { url: string | null; expected_url: string | null; connected: boolean; pending: number; last_error: string | null };
  public_url?: string | null;
}

/** Live state of the bot from Telegram, and the button that registers our webhook. */
function BotStatus() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['bot'], queryFn: () => api.get<BotState>('/telegram/bot') });
  const m = useMutation({
    mutationFn: () => api.post<BotState>('/telegram/bot/connect'),
    onSuccess: (r) => { qc.setQueryData(['bot'], r); qc.invalidateQueries({ queryKey: ['secrets'] }); toast('تم ربط البوت'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  if (q.isLoading) return <Loading />;
  const s = q.data;
  return (
    <div className="rounded-xl bg-slate-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-bold">حالة البوت</p>
        {!s?.configured ? <Badge tone="orange">{s?.reason === 'token_invalid' ? 'Token غير صحيح' : s?.reason === 'unreachable' ? 'تعذّر الاتصال' : 'بانتظار Token'}</Badge>
          : s.webhook?.connected ? <Badge tone="green">يعمل</Badge> : <Badge tone="orange">غير مربوط</Badge>}
      </div>
      {s?.configured && (
        <ul className="mt-2 space-y-1 text-sm">
          <li>البوت: <a className="text-brand" dir="ltr" href={`https://t.me/${s.bot!.username}`} target="_blank" rel="noreferrer">@{s.bot!.username}</a></li>
          <li>الرابط العام: {s.public_url ? <span dir="ltr">{s.public_url}</span> : <span className="text-orange-700">غير محدد (في الإعدادات العامة بالأسفل)</span>}</li>
          {s.webhook?.last_error && <li className="text-red-700">آخر خطأ من Telegram: {s.webhook.last_error}</li>}
        </ul>
      )}
      {s?.reason === 'token_invalid' && <p className="mt-2 text-sm text-red-700">رفض Telegram الـ Token. تأكد من نسخه كاملاً من BotFather.</p>}
      {s?.reason === 'unreachable' && <p className="mt-2 text-sm text-red-700">تعذّر الوصول إلى Telegram من الخادم. تحقق من اتصال الخادم بالإنترنت.</p>}
      {s?.configured && !s.webhook?.connected && can('settings.secrets') && (
        <Button className="mt-3" loading={m.isPending} onClick={() => m.mutate()}>ربط البوت الآن</Button>
      )}
    </div>
  );
}
