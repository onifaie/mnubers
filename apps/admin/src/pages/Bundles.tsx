import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, duration, money, type Bundle, type BundleItem, type DurationUnit } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Card, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Select, Textarea, Toggle, useToast } from '../components/ui';
import { PlanSelect, ServiceSelect, useServices } from './shared';

export function Bundles() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['bundles'], queryFn: () => api.get<Bundle[]>('/bundles') });
  const [editing, setEditing] = useState<Bundle | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Bundle | null>(null);
  const archive = useMutation({
    mutationFn: (b: Bundle) => api.post(`/bundles/${b.id}/archive`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['bundles'] }); setArchiving(null); toast('أُرشفت الباقة الشاملة'); },
  });
  if (q.isLoading) return <Loading />;
  return (
    <>
      <PageHeader title="الباقات الشاملة" subtitle="منتج واحد في سلة يمنح عدة خدمات. عند الدفع يُنشأ اشتراك مستقل لكل خدمة، وإيقاف أحدها لا يوقف الباقي."
        actions={can('products.write') && <Button onClick={() => setEditing('new')}>باقة شاملة جديدة</Button>} />
      <ErrorBox error={q.error} />
      {q.data?.length === 0 && <Empty title="لا توجد باقات شاملة بعد" />}
      <div className="grid gap-6 lg:grid-cols-2">
        {q.data?.map((b) => (
          <Card key={b.id} className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-extrabold text-navy-900">{b.name}</h2>
                <p className="text-sm text-slate-500" dir="ltr">Salla #{b.salla_product_id}{b.salla_variant_id && ` / ${b.salla_variant_id}`}</p>
              </div>
              <div className="text-end"><p className="text-xl font-extrabold">{money(b.expected_price, b.currency)}</p>{b.is_active ? <Badge tone="green">نشطة</Badge> : <Badge tone="gray">معطلة</Badge>}</div>
            </div>
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {b.items.map((i) => (
                <li key={i.service_id} className="flex justify-between px-3 py-2 text-sm">
                  <span className="font-bold">{i.service_name}</span>
                  <span>{i.plan_name} · {i.override_duration_value ? <b className="text-brand">{duration(i.override_duration_value, i.override_duration_unit!)}</b> : duration(i.duration_value!, i.duration_unit!)}</span>
                </li>
              ))}
            </ul>
            {can('products.write') && <div className="flex gap-2"><Button variant="secondary" onClick={() => setEditing(b)}>تعديل</Button><Button variant="ghost" onClick={() => setArchiving(b)}>أرشفة</Button></div>}
          </Card>
        ))}
      </div>
      {editing && <BundleForm b={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <Confirm open={!!archiving} title="أرشفة الباقة الشاملة" danger confirmLabel="أرشفة" loading={archive.isPending}
        message="تتوقف عن البيع، والاشتراكات الممنوحة سابقاً لا تتأثر." onConfirm={() => archiving && archive.mutate(archiving)} onClose={() => setArchiving(null)} />
    </>
  );
}

type Item = { service_id: string; plan_id: string; override_duration_value: string; override_duration_unit: DurationUnit | '' };

function BundleForm({ b, onClose }: { b: Bundle | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const services = useServices();
  const [f, setF] = useState({
    name: b?.name ?? '', description: b?.description ?? '', is_active: b?.is_active ?? true,
    salla_product_id: b?.salla_product_id ?? '', salla_variant_id: b?.salla_variant_id ?? '', salla_url: b?.salla_url ?? '',
    expected_price: b?.expected_price ?? '', allow_coupons: b?.allow_coupons ?? false, min_paid_amount: b?.min_paid_amount ?? '',
  });
  const blank: Item = { service_id: '', plan_id: '', override_duration_value: '', override_duration_unit: '' };
  const [items, setItems] = useState<Item[]>(b?.items.map((i: BundleItem) => ({ service_id: i.service_id, plan_id: i.plan_id, override_duration_value: i.override_duration_value ? String(i.override_duration_value) : '', override_duration_unit: i.override_duration_unit ?? '' })) ?? [blank, blank]);
  const setItem = (i: number, v: Partial<Item>) => setItems((x) => x.map((it, j) => (j === i ? { ...it, ...v } : it)));
  const m = useMutation({
    mutationFn: () => {
      const product = { salla_product_id: f.salla_product_id, salla_variant_id: f.salla_variant_id || null, salla_url: f.salla_url || null, expected_price: f.expected_price, allow_coupons: f.allow_coupons, min_paid_amount: f.allow_coupons && f.min_paid_amount !== '' ? f.min_paid_amount : null };
      const body = {
        name: f.name, description: f.description || null, is_active: f.is_active, product,
        items: items.map((i) => ({ service_id: i.service_id, plan_id: i.plan_id, override_duration_value: i.override_duration_value ? Number(i.override_duration_value) : null, override_duration_unit: i.override_duration_value ? i.override_duration_unit || 'month' : null })),
      };
      return b ? api.patch(`/bundles/${b.id}`, body) : api.post('/bundles', body);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['bundles'] }); toast('تم حفظ الباقة الشاملة'); onClose(); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open wide title={b ? `تعديل ${b.name}` : 'باقة شاملة جديدة'} onClose={onClose}
      footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>حفظ</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><ErrorBox error={m.error} /></div>
        <Field label="اسم الباقة" error={err?.field('name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="باقة VIP الشاملة" /></Field>
        <Field label="السعر في سلة" error={err?.field('product.expected_price')}><Input type="number" step="0.01" min={0} value={f.expected_price} onChange={(e) => setF({ ...f, expected_price: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="الوصف"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
        <Field label="رقم المنتج في سلة" error={err?.field('product.salla_product_id')}><Input dir="ltr" inputMode="numeric" value={f.salla_product_id} onChange={(e) => setF({ ...f, salla_product_id: e.target.value })} /></Field>
        <Field label="رقم الخيار (اختياري)"><Input dir="ltr" inputMode="numeric" value={f.salla_variant_id} onChange={(e) => setF({ ...f, salla_variant_id: e.target.value })} /></Field>
        <div className="sm:col-span-2">
          <p className="mb-2 text-sm font-bold">الخدمات داخل الباقة</p>
          {err?.field('items') && <p className="mb-2 text-xs font-bold text-red-700">{err.field('items')}</p>}
          <div className="space-y-3">
            {items.map((it, i) => (
              <div key={i} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1fr_1fr_auto]">
                <ServiceSelect services={services.list} value={it.service_id} onChange={(v) => setItem(i, { service_id: v, plan_id: '' })} />
                <PlanSelect serviceId={it.service_id} value={it.plan_id} onChange={(v) => setItem(i, { plan_id: v })} />
                <Button variant="ghost" onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label="حذف الخدمة">حذف</Button>
                <div className="grid grid-cols-2 gap-2 sm:col-span-3">
                  <Input type="number" min={1} placeholder="مدة مختلفة (اختياري)" value={it.override_duration_value} onChange={(e) => setItem(i, { override_duration_value: e.target.value })} />
                  <Select value={it.override_duration_unit} onChange={(e) => setItem(i, { override_duration_unit: e.target.value as DurationUnit })} disabled={!it.override_duration_value}>
                    <option value="">مدة الباقة نفسها</option><option value="day">يوم</option><option value="month">شهر</option><option value="year">سنة</option>
                  </Select>
                </div>
              </div>
            ))}
          </div>
          <Button variant="secondary" className="mt-2" onClick={() => setItems([...items, blank])}>إضافة خدمة</Button>
        </div>
        <Toggle checked={f.allow_coupons} onChange={(v) => setF({ ...f, allow_coupons: v })} label="السماح بالكوبونات" />
        <Toggle checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} label="الباقة نشطة" />
      </div>
    </Modal>
  );
}
