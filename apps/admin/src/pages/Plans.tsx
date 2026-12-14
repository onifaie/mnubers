import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, ApiError, duration, money, type DurationUnit, type Plan, type ServiceRef } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Table, Textarea, Toggle, useToast } from '../components/ui';

/** Plans of one service. The same page serves platform 1, platform 2 and each Telegram service, always filtered by service id. */
export function Plans() {
  const { serviceId } = useParams();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Plan | null>(null);
  const key = ['plans', serviceId, archived];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ service: ServiceRef; plans: Plan[] }>(`/services/${serviceId}/plans${archived ? '?archived=true' : ''}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['plans', serviceId] });

  const archive = useMutation({
    mutationFn: (p: Plan) => api.post(`/plans/${p.id}/${p.archived_at ? 'restore' : 'archive'}`),
    onSuccess: (_, p) => { refresh(); setArchiving(null); toast(p.archived_at ? 'أُعيدت الباقة' : 'أُرشفت الباقة'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.put(`/services/${serviceId}/plans/order`, { ids }),
    onSuccess: refresh,
  });
  const move = (i: number, d: -1 | 1) => {
    const ids = (q.data?.plans ?? []).filter((p) => !p.archived_at).map((p) => p.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    reorder.mutate(ids);
  };

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { service, plans } = q.data!;
  const live = plans.filter((p) => !p.archived_at);
  return (
    <>
      <PageHeader
        title={`باقات ${service.display_name}`}
        subtitle={service.type === 'telegram' ? 'باقات هذه الخدمة مستقلة عن باقات المنصات.' : 'هذه الباقات مستقلة تماماً عن باقات المنصة الأخرى. الأسعار والمدد تُقرأ من هنا في البوت والتحقق من الدفع.'}
        actions={can('plans.write') && <Button onClick={() => setEditing('new')}>إضافة باقة</Button>}
      />
      <div className="mb-3"><Toggle checked={archived} onChange={setArchived} label="عرض الباقات المؤرشفة" /></div>
      {plans.length === 0 ? (
        <Empty title="لا توجد باقات بعد">{can('plans.write') && <Button onClick={() => setEditing('new')}>أضف أول باقة</Button>}</Empty>
      ) : (
        <Table head={['الترتيب', 'الباقة', 'المدة', 'السعر', 'الحالة', 'اشتراكات نشطة', 'منتجات سلة', '']}>
          {plans.map((p) => {
            const i = live.indexOf(p);
            return (
              <tr key={p.id} className={p.archived_at ? 'bg-slate-50 text-slate-500' : ''}>
                <td className="px-4 py-3">
                  {!p.archived_at && can('plans.write') && (
                    <div className="flex gap-1">
                      <button aria-label="أعلى" disabled={i === 0} onClick={() => move(i, -1)} className="grid size-9 place-items-center rounded-lg border border-slate-200 disabled:opacity-30">↑</button>
                      <button aria-label="أسفل" disabled={i === live.length - 1} onClick={() => move(i, 1)} className="grid size-9 place-items-center rounded-lg border border-slate-200 disabled:opacity-30">↓</button>
                    </div>
                  )}
                </td>
                <td className="px-4 py-3"><p className="font-bold">{p.name}</p>{p.description && <p className="text-xs text-slate-500">{p.description}</p>}</td>
                <td className="px-4 py-3">{duration(p.duration_value, p.duration_unit)}</td>
                <td className="px-4 py-3 font-bold">{money(p.price, p.currency)}</td>
                <td className="px-4 py-3">{p.archived_at ? <Badge tone="gray">مؤرشفة</Badge> : p.is_active ? <Badge tone="green">نشطة</Badge> : <Badge tone="gray">معطلة</Badge>}</td>
                <td className="px-4 py-3">{p.active_subscriptions}</td>
                <td className="px-4 py-3">{p.products_count === 0 && !p.archived_at ? <Badge tone="orange">غير مربوطة</Badge> : p.products_count}</td>
                <td className="px-4 py-3">
                  {can('plans.write') && (
                    <div className="flex gap-1">
                      {!p.archived_at && <Button variant="ghost" onClick={() => setEditing(p)}>تعديل</Button>}
                      <Button variant="ghost" onClick={() => (p.archived_at ? archive.mutate(p) : setArchiving(p))}>{p.archived_at ? 'استعادة' : 'أرشفة'}</Button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {editing && <PlanForm serviceId={serviceId!} plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      <Confirm open={!!archiving} title="أرشفة الباقة" danger confirmLabel="أرشفة" loading={archive.isPending}
        message={<>ستختفي «{archiving?.name}» من البوت ولن تُباع مجدداً. الاشتراكات الحالية ({archiving?.active_subscriptions}) لا تتأثر.</>}
        onConfirm={() => archiving && archive.mutate(archiving)} onClose={() => setArchiving(null)} />
    </>
  );
}

function PlanForm({ serviceId, plan, onClose, onSaved }: { serviceId: string; plan: Plan | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: plan?.name ?? '', description: plan?.description ?? '', duration_value: String(plan?.duration_value ?? 1), duration_unit: plan?.duration_unit ?? ('month' as DurationUnit),
    price: plan?.price ?? '', currency: plan?.currency ?? 'SAR', max_users: plan?.max_users ? String(plan.max_users) : '', is_active: plan?.is_active ?? true,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const m = useMutation({
    mutationFn: () => {
      const body = { ...f, max_users: f.max_users ? Number(f.max_users) : null, description: f.description || null };
      return plan ? api.patch(`/plans/${plan.id}`, body) : api.post(`/services/${serviceId}/plans`, body);
    },
    onSuccess: () => { onSaved(); toast('تم حفظ الباقة'); onClose(); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open title={plan ? `تعديل ${plan.name}` : 'باقة جديدة'} onClose={onClose}
      footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>حفظ</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><ErrorBox error={m.error} /></div>
        <div className="sm:col-span-2"><Field label="اسم الباقة" error={err?.field('name')}><Input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="اشتراك ثلاثة أشهر" /></Field></div>
        <div className="sm:col-span-2"><Field label="الوصف"><Textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></Field></div>
        <Field label="المدة" error={err?.field('duration_value')}><Input type="number" min={1} inputMode="numeric" value={f.duration_value} onChange={(e) => set('duration_value', e.target.value)} /></Field>
        <Field label="الوحدة"><Select value={f.duration_unit} onChange={(e) => set('duration_unit', e.target.value as DurationUnit)}><option value="day">يوم</option><option value="month">شهر</option><option value="year">سنة</option></Select></Field>
        <Field label="السعر" error={err?.field('price')}><Input type="number" min={0} step="0.01" inputMode="decimal" value={f.price} onChange={(e) => set('price', e.target.value)} /></Field>
        <Field label="العملة" error={err?.field('currency')}><Input dir="ltr" maxLength={3} value={f.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} /></Field>
        <Field label="الحد الأقصى للمستخدمين" hint="اتركه فارغاً إن لم يوجد" error={err?.field('max_users')}><Input type="number" min={1} value={f.max_users} onChange={(e) => set('max_users', e.target.value)} /></Field>
        <div className="flex items-end"><Toggle checked={f.is_active} onChange={(v) => set('is_active', v)} label="الباقة نشطة وتظهر للعميل" /></div>
        {plan && plan.active_subscriptions > 0 && <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900 sm:col-span-2">تغيير الاسم أو السعر يسري على المشتريات الجديدة فقط. الاشتراكات الحالية تحتفظ باسم الباقة وسعرها وقت الشراء.</p>}
      </div>
    </Modal>
  );
}
