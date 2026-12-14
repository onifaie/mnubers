import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, type TelegramGroup, type TelegramService } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Card, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Textarea, Toggle, useToast } from '../components/ui';

const TYPE = { group: 'قروب', supergroup: 'قروب', channel: 'قناة' } as const;

export function Telegram() {
  const can = useCan();
  const q = useQuery({ queryKey: ['telegram'], queryFn: () => api.get<TelegramService[]>('/telegram/services') });
  const [svc, setSvc] = useState<TelegramService | 'new' | null>(null);
  const [groupFor, setGroupFor] = useState<TelegramService | null>(null);
  if (q.isLoading) return <Loading />;
  return (
    <>
      <PageHeader title="قروبات وباقات Telegram" subtitle="كل خدمة Telegram (مثل VIP أو التوصيات) لها باقاتها، وقد تمنح عدة قروبات وقنوات معاً."
        actions={can('telegram.write') && <Button onClick={() => setSvc('new')}>إضافة خدمة Telegram</Button>} />
      <ErrorBox error={q.error} />
      {q.data?.length === 0 && <Empty title="لا توجد خدمات Telegram بعد" />}
      <div className="grid gap-6 lg:grid-cols-2">
        {q.data?.map((s) => (
          <Card key={s.id} className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-slate-500" dir="ltr">{s.code}</p>
                <h2 className="text-xl font-extrabold text-navy-900">{s.display_name}</h2>
                {s.description && <p className="text-sm text-slate-600">{s.description}</p>}
              </div>
              {s.is_visible ? <Badge tone="green">ظاهرة</Badge> : <Badge tone="gray">مخفية</Badge>}
            </div>
            <div className="flex gap-6 text-sm"><p><b>{s.active_subscriptions}</b> اشتراك نشط</p><p><b>{s.plans_count}</b> باقة</p></div>
            <div>
              <p className="mb-2 text-sm font-bold">القروبات والقنوات</p>
              {s.groups.length === 0 ? <p className="text-sm text-orange-700">لم يُضف أي قروب. لن يحصل المشترك على رابط انضمام.</p> : (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {s.groups.map((g) => <GroupRow key={g.id} g={g} />)}
                </ul>
              )}
            </div>
            <div className="mt-auto flex flex-wrap gap-2">
              <Link to={`/services/${s.id}/plans`} className="inline-flex min-h-11 items-center rounded-lg bg-navy-900 px-4 text-sm font-bold text-white hover:bg-navy-800">إدارة الباقات</Link>
              {can('telegram.write') && <Button variant="secondary" onClick={() => setGroupFor(s)}>إضافة قروب أو قناة</Button>}
              {can('telegram.write') && <Button variant="ghost" onClick={() => setSvc(s)}>تعديل</Button>}
            </div>
          </Card>
        ))}
      </div>
      {svc && <ServiceForm s={svc === 'new' ? null : svc} onClose={() => setSvc(null)} />}
      {groupFor && <GroupForm s={groupFor} onClose={() => setGroupFor(null)} />}
    </>
  );
}

function GroupRow({ g }: { g: TelegramGroup }) {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const m = useMutation({
    mutationFn: () => api.post(`/telegram/groups/${g.id}/archive`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['telegram'] }); toast('أُزيل القروب من الخدمة'); setConfirm(false); },
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
      <div>
        <p className="font-bold">{g.title ?? 'بدون اسم'} <span className="font-normal text-slate-500">· {TYPE[g.chat_type]}</span></p>
        <p className="text-xs text-slate-500" dir="ltr">{g.chat_id}</p>
      </div>
      <div className="flex items-center gap-2">
        {g.bot_rights_ok ? <Badge tone="green">البوت مشرف</Badge> : <Badge tone="orange">بانتظار ربط البوت</Badge>}
        {can('telegram.write') && <Button variant="ghost" onClick={() => setConfirm(true)}>إزالة</Button>}
      </div>
      <Confirm open={confirm} title="إزالة القروب" danger confirmLabel="إزالة" loading={m.isPending}
        message="لن يحصل المشتركون الجدد على رابط هذا القروب. الأعضاء الحاليون لا يُخرَجون تلقائياً." onConfirm={() => m.mutate()} onClose={() => setConfirm(false)} />
    </li>
  );
}

function ServiceForm({ s, onClose }: { s: TelegramService | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ code: s?.code ?? '', display_name: s?.display_name ?? '', description: s?.description ?? '', is_visible: s?.is_visible ?? true });
  const m = useMutation({
    mutationFn: () => {
      const body = { display_name: f.display_name, description: f.description || null, is_visible: f.is_visible };
      return s ? api.patch(`/telegram/services/${s.id}`, body) : api.post('/telegram/services', { ...body, code: f.code });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['telegram'] }); toast('تم الحفظ'); onClose(); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open title={s ? `تعديل ${s.display_name}` : 'خدمة Telegram جديدة'} onClose={onClose}
      footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>حفظ</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></>}>
      <div className="space-y-4">
        <ErrorBox error={m.error} />
        {!s && <Field label="المعرّف الثابت" hint="بالإنجليزية، لا يتغير لاحقاً، مثل tg_vip" error={err?.field('code')}><Input dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toLowerCase() })} /></Field>}
        <Field label="الاسم الظاهر" error={err?.field('display_name')}><Input value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} placeholder="مجموعة VIP" /></Field>
        <Field label="الوصف"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Toggle checked={f.is_visible} onChange={(v) => setF({ ...f, is_visible: v })} label="عرض الخدمة للعميل في البوت" />
      </div>
    </Modal>
  );
}

function GroupForm({ s, onClose }: { s: TelegramService; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ chat_id: '', chat_type: 'supergroup', title: '' });
  const m = useMutation({
    mutationFn: () => api.post(`/telegram/services/${s.id}/groups`, { ...f, title: f.title || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['telegram'] }); toast('أُضيف القروب'); onClose(); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open title={`إضافة قروب أو قناة إلى ${s.display_name}`} onClose={onClose}
      footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>إضافة</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></>}>
      <div className="space-y-4">
        <ErrorBox error={m.error} />
        <Field label="معرّف المحادثة (Chat ID)" hint="رقم يبدأ عادة بـ -100. بعد تشغيل البوت ستُضاف القروبات تلقائياً عند جعله مشرفاً." error={err?.field('chat_id')}>
          <Input dir="ltr" inputMode="numeric" value={f.chat_id} onChange={(e) => setF({ ...f, chat_id: e.target.value })} placeholder="-1001234567890" />
        </Field>
        <Field label="النوع"><Select value={f.chat_type} onChange={(e) => setF({ ...f, chat_type: e.target.value })}><option value="supergroup">قروب</option><option value="channel">قناة</option><option value="group">قروب عادي</option></Select></Field>
        <Field label="الاسم"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
