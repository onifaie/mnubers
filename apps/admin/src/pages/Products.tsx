import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, money, type Product } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Confirm, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Table, Toggle, useToast } from '../components/ui';
import { PlanSelect, ServiceSelect, useServices } from './shared';

export function Products() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['products'], queryFn: () => api.get<Product[]>('/products') });
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Product | null>(null);
  const archive = useMutation({
    mutationFn: (p: Product) => api.post(`/products/${p.id}/archive`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['products'] }); setArchiving(null); toast('أُرشف المنتج'); },
  });
  if (q.isLoading) return <Loading />;
  const singles = q.data?.filter((p) => p.kind === 'single') ?? [];
  return (
    <>
      <PageHeader title="منتجات سلة" subtitle="كل منتج في سلة يُربط برقمه (وبرقم الخيار إن وجد) بخدمة وباقة محددة. التفعيل يعتمد على هذا الربط وحده، لا على اسم المنتج."
        actions={can('products.write') && <Button onClick={() => setEditing('new')}>ربط منتج</Button>} />
      <ErrorBox error={q.error} />
      {singles.length === 0 ? <Empty title="لم يُربط أي منتج بعد" /> : (
        <Table head={['منتج سلة', 'يفعّل', 'السعر المعتمد', 'الكوبونات', 'الحالة', '']}>
          {singles.map((p) => (
            <tr key={p.id}>
              <td className="px-4 py-3">
                <p className="font-bold" dir="ltr">#{p.salla_product_id}{p.salla_variant_id && ` / ${p.salla_variant_id}`}</p>
                {p.name_snapshot && <p className="text-xs text-slate-500">{p.name_snapshot}</p>}
              </td>
              <td className="px-4 py-3"><p className="font-bold">{p.service_name}</p><p className="text-xs text-slate-500">{p.plan_name}</p></td>
              <td className="px-4 py-3">
                <p className="font-bold">{money(p.expected_price, p.currency)}</p>
                {p.plan_price && Number(p.plan_price) !== Number(p.expected_price) && <Badge tone="orange">يختلف عن سعر الباقة {money(p.plan_price)}</Badge>}
              </td>
              <td className="px-4 py-3 text-xs">{p.allow_coupons ? `مسموحة${p.min_paid_amount ? `، بحد أدنى ${money(p.min_paid_amount)}` : ''}` : 'غير مسموحة'}</td>
              <td className="px-4 py-3">{p.is_active ? <Badge tone="green">نشط</Badge> : <Badge tone="gray">معطل</Badge>}</td>
              <td className="px-4 py-3">{can('products.write') && <div className="flex gap-1"><Button variant="ghost" onClick={() => setEditing(p)}>تعديل</Button><Button variant="ghost" onClick={() => setArchiving(p)}>أرشفة</Button></div>}</td>
            </tr>
          ))}
        </Table>
      )}
      {editing && <ProductForm p={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <Confirm open={!!archiving} title="أرشفة المنتج" danger confirmLabel="أرشفة" loading={archive.isPending}
        message="الطلبات الجديدة لهذا المنتج لن تُفعَّل تلقائياً وستذهب للمراجعة. الطلبات السابقة لا تتأثر." onConfirm={() => archiving && archive.mutate(archiving)} onClose={() => setArchiving(null)} />
    </>
  );
}

function ProductForm({ p, onClose }: { p: Product | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const services = useServices();
  const [f, setF] = useState({
    service_id: p?.service_id ?? '', plan_id: p?.plan_id ?? '', salla_product_id: p?.salla_product_id ?? '', salla_variant_id: p?.salla_variant_id ?? '',
    salla_url: p?.salla_url ?? '', name_snapshot: p?.name_snapshot ?? '', expected_price: p?.expected_price ?? '', currency: p?.currency ?? 'SAR',
    price_includes_vat: p?.price_includes_vat ?? true, allow_coupons: p?.allow_coupons ?? false, min_paid_amount: p?.min_paid_amount ?? '', is_active: p?.is_active ?? true,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const m = useMutation({
    mutationFn: () => {
      const body = {
        ...f, salla_variant_id: f.salla_variant_id || null, salla_url: f.salla_url || null, name_snapshot: f.name_snapshot || null,
        expected_price: f.expected_price === '' ? undefined : f.expected_price, min_paid_amount: f.allow_coupons && f.min_paid_amount !== '' ? f.min_paid_amount : null,
      };
      return p ? api.patch(`/products/${p.id}`, body) : api.post('/products', body);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['products'] }); qc.invalidateQueries({ queryKey: ['plans'] }); toast('تم حفظ المنتج'); onClose(); },
  });
  const err = m.error instanceof ApiError ? m.error : undefined;
  return (
    <Modal open wide title={p ? 'تعديل ربط المنتج' : 'ربط منتج سلة بباقة'} onClose={onClose}
      footer={<><Button loading={m.isPending} onClick={() => m.mutate()}>حفظ</Button><Button variant="secondary" onClick={onClose}>إلغاء</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><ErrorBox error={m.error} /></div>
        <Field label="الخدمة" error={err?.field('service_id')}><ServiceSelect services={services.list} value={f.service_id} onChange={(v) => setF({ ...f, service_id: v, plan_id: '' })} /></Field>
        <Field label="الباقة" error={err?.field('plan_id')}>
          <PlanSelect serviceId={f.service_id} value={f.plan_id} onChange={(v, plan) => setF({ ...f, plan_id: v, expected_price: f.expected_price || plan?.price || '' })} />
        </Field>
        <Field label="رقم المنتج في سلة (Product ID)" error={err?.field('salla_product_id')}><Input dir="ltr" inputMode="numeric" value={f.salla_product_id} onChange={(e) => set('salla_product_id', e.target.value)} /></Field>
        <Field label="رقم الخيار (Variant ID)" hint="عند وجود خيارات للمنتج فقط" error={err?.field('salla_variant_id')}><Input dir="ltr" inputMode="numeric" value={f.salla_variant_id} onChange={(e) => set('salla_variant_id', e.target.value)} /></Field>
        <Field label="رابط المنتج في سلة" error={err?.field('salla_url')}><Input dir="ltr" type="url" value={f.salla_url} onChange={(e) => set('salla_url', e.target.value)} /></Field>
        <Field label="اسم المنتج في سلة" hint="للعرض فقط، لا يُعتمد عليه في التفعيل"><Input value={f.name_snapshot} onChange={(e) => set('name_snapshot', e.target.value)} /></Field>
        <Field label="السعر المعتمد للتحقق" hint="سعر الوحدة كما في سلة. افتراضياً سعر الباقة." error={err?.field('expected_price')}><Input type="number" step="0.01" min={0} value={f.expected_price} onChange={(e) => set('expected_price', e.target.value)} /></Field>
        <Field label="العملة"><Input dir="ltr" maxLength={3} value={f.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} /></Field>
        <Toggle checked={f.price_includes_vat} onChange={(v) => set('price_includes_vat', v)} label="السعر شامل الضريبة" />
        <Toggle checked={f.is_active} onChange={(v) => set('is_active', v)} label="المنتج نشط" />
        <Toggle checked={f.allow_coupons} onChange={(v) => set('allow_coupons', v)} label="السماح بالكوبونات" />
        {f.allow_coupons && <Field label="أقل مبلغ مقبول بعد الخصم" error={err?.field('min_paid_amount')}><Input type="number" step="0.01" min={0} value={f.min_paid_amount} onChange={(e) => set('min_paid_amount', e.target.value)} /></Field>}
        <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900 sm:col-span-2">تأكد أن المنتج في سلة يحتوي على حقل «معرّف التلجرام» الإلزامي، فهو ما يربط الطلب بحساب العميل.</p>
      </div>
    </Modal>
  );
}
