import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ACC_STATUS, api, date, fullName, money, SUB_STATUS, type UserProfile, type UserRow } from '../api';
import { useCan } from '../auth';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Table, Textarea, useToast } from '../components/ui';

export function Users() {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => { setTerm(q); setPage(0); }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const size = 25;
  const r = useQuery({
    queryKey: ['users', term, page],
    queryFn: () => api.get<{ rows: UserRow[]; total: number }>(`/users?q=${encodeURIComponent(term)}&limit=${size}&offset=${page * size}`),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="المستخدمون" subtitle="ابحث بالاسم أو @اسم المستخدم أو معرّف Telegram أو رقم طلب سلة أو البريد أو الجوال." />
      <div className="mb-4 max-w-xl"><Input type="search" placeholder="بحث..." value={q} onChange={(e) => setQ(e.target.value)} aria-label="بحث المستخدمين" /></div>
      <ErrorBox error={r.error} />
      {r.isLoading ? <Loading /> : r.data?.rows.length === 0 ? <Empty title={term ? 'لا نتائج' : 'لم يسجّل أي مستخدم بعد. يسجّل العملاء عند ضغط Start في البوت.'} /> : (
        <>
          <Table head={['العميل', 'معرّف Telegram', 'اشتراكات نشطة', 'التسجيل', 'آخر ظهور', 'الحالة']}>
            {r.data?.rows.map((u) => (
              <tr key={u.id} className="hover:bg-slate-50">
                <td className="px-4 py-3"><Link to={`/users/${u.id}`} className="font-bold text-brand">{fullName(u)}</Link>{u.telegram_username && <p className="text-xs text-slate-500" dir="ltr">@{u.telegram_username}</p>}</td>
                <td className="px-4 py-3 font-mono" dir="ltr">{u.telegram_user_id}</td>
                <td className="px-4 py-3">{u.active_subscriptions}</td>
                <td className="px-4 py-3">{date(u.registered_at)}</td>
                <td className="px-4 py-3">{date(u.last_seen_at)}</td>
                <td className="px-4 py-3">{u.status === 'active' ? <Badge tone="green">نشط</Badge> : <Badge tone="red">محظور</Badge>}</td>
              </tr>
            ))}
          </Table>
          <div className="mt-3 flex items-center gap-3 text-sm">
            <span>{r.data?.total} مستخدم</span>
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>السابق</Button>
            <Button variant="secondary" disabled={(page + 1) * size >= (r.data?.total ?? 0)} onClick={() => setPage(page + 1)}>التالي</Button>
          </div>
        </>
      )}
    </>
  );
}

export function UserDetail() {
  const { id } = useParams();
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const [blocking, setBlocking] = useState(false);
  const [reason, setReason] = useState('');
  const q = useQuery({ queryKey: ['user', id], queryFn: () => api.get<UserProfile>(`/users/${id}`) });
  const m = useMutation({
    mutationFn: (block: boolean) => (block ? api.post(`/users/${id}/block`, { reason }) : api.post(`/users/${id}/unblock`)),
    onSuccess: (_, block) => { qc.invalidateQueries({ queryKey: ['user', id] }); setBlocking(false); setReason(''); toast(block ? 'تم حظر العميل' : 'أُلغي الحظر'); },
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { user, subscriptions, accounts, orders, memberships } = q.data!;
  return (
    <>
      <PageHeader title={fullName(user)} subtitle={`معرّف Telegram: ${user.telegram_user_id}${user.telegram_username ? ` · @${user.telegram_username}` : ''}`}
        actions={can('users.write') && (user.status === 'active'
          ? <Button variant="danger" onClick={() => setBlocking(true)}>حظر من البوت</Button>
          : <Button variant="secondary" loading={m.isPending} onClick={() => m.mutate(false)}>إلغاء الحظر</Button>)} />
      {user.status === 'blocked' && <p className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">محظور: {user.blocked_reason}</p>}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <h2 className="mb-3 font-extrabold text-navy-900">البيانات</h2>
          <dl className="space-y-2 text-sm">
            {[['الجوال', user.phone_e164 ? `${user.phone_e164}${user.phone_verified_at ? ' (موثّق)' : ''}` : '—'], ['البريد', user.email ?? '—'], ['التسجيل', date(user.registered_at)], ['آخر ظهور', date(user.last_seen_at)]].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="font-semibold" dir="auto">{v}</dd></div>
            ))}
          </dl>
        </Card>
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-extrabold text-navy-900">الاشتراكات (كل خدمة مستقلة)</h2>
          {subscriptions.length === 0 ? <p className="text-sm text-slate-500">لا توجد اشتراكات.</p> : (
            <ul className="divide-y divide-slate-100">
              {subscriptions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div><p className="font-bold">{s.service_name}</p><p className="text-xs text-slate-500">{s.plan_name_snapshot} · {date(s.starts_at)} ← {date(s.ends_at)}</p></div>
                  <div className="flex items-center gap-2">
                    {s.remaining_days != null && <span className={`text-sm font-bold ${s.remaining_days <= 3 ? 'text-orange-700' : ''}`}>{s.remaining_days} يوم متبقٍ</span>}
                    <Badge tone={SUB_STATUS[s.status][1]}>{SUB_STATUS[s.status][0]}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-extrabold text-navy-900">حسابات المنصات</h2>
          {accounts.length === 0 ? <p className="text-sm text-slate-500">لا توجد حسابات.</p> : (
            <ul className="divide-y divide-slate-100">
              {accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div><p className="font-bold">{a.service_name}</p><p className="text-xs text-slate-500" dir="ltr">{a.username}</p></div>
                  <div className="flex items-center gap-2"><Badge tone={ACC_STATUS[a.status][1]}>{ACC_STATUS[a.status][0]}</Badge><Link className="text-sm text-brand" to={`/accounts/${a.id}`}>التفاصيل</Link></div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="mb-3 font-extrabold text-navy-900">قروبات Telegram</h2>
          {memberships.length === 0 ? <p className="text-sm text-slate-500">لا توجد عضويات.</p> : memberships.map((m2) => <p key={m2.id} className="text-sm">{m2.title} · {m2.status}</p>)}
        </Card>
        <Card className="lg:col-span-3">
          <h2 className="mb-3 font-extrabold text-navy-900">طلبات سلة</h2>
          {orders.length === 0 ? <p className="text-sm text-slate-500">لا توجد طلبات.</p> : (
            <Table head={['رقم الطلب', 'المبلغ', 'الحالة', 'التاريخ']}>
              {orders.map((o) => <tr key={o.id}><td className="px-4 py-2" dir="ltr">{o.reference_id ?? o.salla_order_id}</td><td className="px-4 py-2">{o.grand_total ? money(o.grand_total, o.currency ?? 'SAR') : '—'}</td><td className="px-4 py-2">{o.processing}</td><td className="px-4 py-2">{date(o.created_at)}</td></tr>)}
            </Table>
          )}
        </Card>
      </div>
      <Modal open={blocking} title="حظر العميل من البوت" onClose={() => setBlocking(false)}
        footer={<><Button variant="danger" loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate(true)}>حظر</Button><Button variant="secondary" onClick={() => setBlocking(false)}>إلغاء</Button></>}>
        <p className="mb-3 text-sm text-slate-600">لن يستطيع استخدام البوت. اشتراكاته لا تتأثر؛ أوقف كل اشتراك على حدة إن لزم.</p>
        <Field label="السبب"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorBox error={m.error} />
      </Modal>
    </>
  );
}
