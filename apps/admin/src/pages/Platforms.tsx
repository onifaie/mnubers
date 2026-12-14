import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, type Connection, type Platform } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Textarea, Toggle, useToast } from '../components/ui';

export function Platforms() {
  const q = useQuery({ queryKey: ['platforms'], queryFn: () => api.get<Platform[]>('/platforms') });
  const [editing, setEditing] = useState<Platform | null>(null);
  const [conn, setConn] = useState<Platform | null>(null);
  if (q.isLoading) return <Loading />;
  return (
    <>
      <PageHeader title="إدارة المنصات التحليلية" subtitle="الاسم الظاهر للعميل يتغير هنا دون تعديل الكود. معرّف المنصة الثابت لا يتغير، فتبقى الاشتراكات والطلبات القديمة مرتبطة بها." />
      <ErrorBox error={q.error} />
      <div className="grid gap-6 lg:grid-cols-2">
        {q.data?.map((p, i) => <PlatformCard key={p.id} p={p} index={i} onEdit={() => setEditing(p)} onConn={() => setConn(p)} />)}
      </div>
      {editing && <EditPlatform p={editing} onClose={() => setEditing(null)} />}
      {conn && <ConnectionDialog p={conn} onClose={() => setConn(null)} />}
    </>
  );
}

const ORDINAL = ['المنصة التحليلية الأولى', 'المنصة التحليلية الثانية'];

function PlatformCard({ p, index, onEdit, onConn }: { p: Platform; index: number; onEdit: () => void; onConn: () => void }) {
  const can = useCan();
  const s = p.stats;
  const stats: [string, number, string][] = [
    ['المشتركون', s.subscribers, 'text-navy-900'],
    ['اشتراكات نشطة', s.active_subscriptions, 'text-green-700'],
    ['الحسابات النشطة', s.active_accounts, 'text-green-700'],
    ['قريبة من الانتهاء', s.expiring_soon, 'text-orange-700'],
    ['منتهية', s.expired_subscriptions, 'text-red-700'],
    ['موقوفة', s.suspended_subscriptions, 'text-slate-600'],
  ];
  return (
    <Card className="flex flex-col gap-5">
      <div className="flex items-start gap-4">
        <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-xl bg-slate-100 text-2xl font-extrabold text-navy-900">
          {p.logo_path ? <img src={p.logo_path} alt="" className="size-full object-contain" /> : p.display_name.slice(0, 1)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-slate-500">{ORDINAL[index] ?? 'منصة تحليلية'} · <span dir="ltr">{p.code}</span></p>
          <h2 className="truncate text-xl font-extrabold text-navy-900">{p.display_name}</h2>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {p.is_visible ? <Badge tone="green">ظاهرة للعميل</Badge> : <Badge tone="gray">مخفية عن العميل</Badge>}
            {p.is_enabled ? <Badge tone="blue">التفعيل يعمل</Badge> : <Badge tone="red">التفعيل متوقف</Badge>}
            {p.api_mode === 'api' ? <Badge tone="blue">ربط API</Badge> : <Badge tone="orange">تفعيل يدوي</Badge>}
          </div>
        </div>
      </div>
      {p.description && <p className="text-sm text-slate-600">{p.description}</p>}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map(([l, v, c]) => (
          <div key={l} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-xs font-semibold text-slate-500">{l}</dt>
            <dd className={`text-2xl font-extrabold ${c}`}>{v.toLocaleString('ar-SA-u-nu-latn')}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-1 text-sm">
        <p><span className="font-bold">الموقع: </span>{p.website_url ? <a className="text-brand" href={p.website_url} target="_blank" rel="noreferrer" dir="ltr">{p.website_url}</a> : <span className="text-slate-400">غير محدد</span>}</p>
        <p><span className="font-bold">رابط الدخول: </span>{p.login_url ? <span dir="ltr">{p.login_url}</span> : <span className="text-slate-400">غير محدد</span>}</p>
      </div>
      <div className="mt-auto flex flex-wrap gap-2">
        {can('platforms.write') && <Button onClick={onEdit}>تعديل بيانات المنصة</Button>}
        <Link to={`/services/${p.id}/plans`} className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 text-sm font-bold text-navy-900 hover:bg-slate-50">إدارة الباقات ({p.stats.plans_count})</Link>
        <Button variant="ghost" onClick={onConn}>إعدادات التكامل API</Button>
      </div>
    </Card>
  );
}

function EditPlatform({ p, onClose }: { p: Platform; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    display_name: p.display_name, internal_name: p.internal_name, description: p.description ?? '', website_url: p.website_url ?? '',
    login_url: p.login_url ?? '', is_visible: p.is_visible, is_enabled: p.is_enabled,
  });
  const [logo, setLogo] = useState<File | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const m = useMutation({
    mutationFn: async () => {
      await api.patch(`/platforms/${p.id}`, f);
      if (logo) {
        const fd = new FormData();
        fd.append('file', logo);
        await api.put(`/platforms/${p.id}/logo`, fd);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['platforms'] });
      toast('تم حفظ بيانات المنصة');
      onClose();
    },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open title={`تعديل بيانات ${p.display_name}`} onClose={onClose} wide
      footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>حفظ</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><ErrorBox error={m.error} /></div>
        <Field label="الاسم الظاهر للعميل" error={err?.field('display_name')} hint="يظهر في البوت واللوحة"><Input value={f.display_name} onChange={(e) => set('display_name', e.target.value)} /></Field>
        <Field label="الاسم الداخلي" error={err?.field('internal_name')} hint="للإدارة فقط"><Input value={f.internal_name} onChange={(e) => set('internal_name', e.target.value)} /></Field>
        <div className="sm:col-span-2"><Field label="الوصف" error={err?.field('description')}><Textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></Field></div>
        <Field label="رابط الموقع" error={err?.field('website_url')}><Input dir="ltr" type="url" value={f.website_url} onChange={(e) => set('website_url', e.target.value)} /></Field>
        <Field label="رابط تسجيل الدخول" error={err?.field('login_url')}><Input dir="ltr" type="url" value={f.login_url} onChange={(e) => set('login_url', e.target.value)} /></Field>
        <Field label="الشعار" hint="PNG أو JPG أو WebP، حتى 1MB"><Input type="file" accept="image/png,image/jpeg,image/webp" className="py-2" onChange={(e) => setLogo(e.target.files?.[0] ?? null)} /></Field>
        <div className="flex flex-col justify-end">
          <Toggle checked={f.is_visible} onChange={(v) => set('is_visible', v)} label="عرض المنصة للعميل في البوت" />
          <Toggle checked={f.is_enabled} onChange={(v) => set('is_enabled', v)} label="تفعيل الاشتراكات الجديدة" />
        </div>
        <p className="text-xs text-slate-500 sm:col-span-2">المعرّف الثابت <span dir="ltr" className="font-mono">{p.code}</span> لا يتغير، وكل الاشتراكات والطلبات مرتبطة به.</p>
      </div>
    </Modal>
  );
}

const CAPS: [string, string][] = [['create', 'إنشاء حساب'], ['find', 'البحث عن حساب'], ['extend', 'تمديد الاشتراك'], ['disable', 'تعطيل الحساب'], ['enable', 'إعادة التفعيل'], ['reset_password', 'إعادة تعيين كلمة المرور']];

function ConnectionDialog({ p, onClose }: { p: Platform; onClose: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['connection', p.id], queryFn: () => api.get<Connection>(`/platforms/${p.id}/connection`) });
  const [f, setF] = useState<{ base_url: string; auth_type: string; mode: 'api' | 'manual'; capabilities: Record<string, boolean>; secret: string } | null>(null);
  const v = f ?? (q.data ? { base_url: q.data.base_url ?? '', auth_type: q.data.auth_type, mode: q.data.mode, capabilities: q.data.capabilities ?? {}, secret: '' } : null);
  const canEdit = can('platforms.write') && can('platforms.secrets');
  const m = useMutation({
    mutationFn: () => {
      const { secret, ...rest } = v!;
      return api.put(`/platforms/${p.id}/connection`, secret ? { ...rest, secret } : rest);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['connection', p.id] });
      qc.invalidateQueries({ queryKey: ['platforms'] });
      toast('تم حفظ إعدادات التكامل');
      onClose();
    },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open title={`إعدادات التكامل: ${p.display_name}`} onClose={onClose} wide
      footer={canEdit ? <><Button loading={m.isPending} onClick={() => m.mutate()} disabled={!v}>حفظ</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></> : undefined}>
      {!v ? <Loading /> : (
        <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><ErrorBox error={m.error ?? q.error} /></div>
          {!canEdit && <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm sm:col-span-2">عرض فقط: تعديل أسرار التكامل لمالك النظام.</p>}
          <Field label="طريقة التفعيل">
            <Select value={v.mode} onChange={(e) => setF({ ...v, mode: e.target.value as 'api' | 'manual' })}>
              <option value="manual">يدوي (مهمة للمدير)</option>
              <option value="api">آلي عبر API</option>
            </Select>
          </Field>
          <Field label="نوع المصادقة">
            <Select value={v.auth_type} onChange={(e) => setF({ ...v, auth_type: e.target.value })}>
              <option value="api_key">مفتاح API</option><option value="hmac">HMAC</option><option value="oauth2">OAuth2</option><option value="basic">Basic</option><option value="none">بدون</option>
            </Select>
          </Field>
          <div className="sm:col-span-2"><Field label="عنوان API" error={err?.field('base_url')}><Input dir="ltr" value={v.base_url} onChange={(e) => setF({ ...v, base_url: e.target.value })} placeholder="https://platform.example.com/api" /></Field></div>
          <div className="sm:col-span-2">
            <Field label="المفتاح السري" hint={q.data?.has_secret ? 'محفوظ ومشفّر. اتركه فارغاً للإبقاء عليه.' : 'غير محفوظ بعد.'}>
              <Input dir="ltr" type="password" autoComplete="new-password" value={v.secret} onChange={(e) => setF({ ...v, secret: e.target.value })} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <p className="mb-1 text-sm font-bold">العمليات التي يدعمها API المنصة</p>
            <div className="grid sm:grid-cols-2">
              {CAPS.map(([k, l]) => <Toggle key={k} label={l} checked={!!v.capabilities[k]} onChange={(c) => setF({ ...v, capabilities: { ...v.capabilities, [k]: c } })} />)}
            </div>
          </div>
        </fieldset>
      )}
    </Modal>
  );
}
