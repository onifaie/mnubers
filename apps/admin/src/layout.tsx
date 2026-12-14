import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { api, type Platform } from './api';
import { useAdmin } from './auth';

function Item({ to, children, end }: { to: string; children: ReactNode; end?: boolean }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => `flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold transition ${isActive ? 'bg-white text-navy-900' : 'text-blue-100 hover:bg-navy-800'}`}>
      {children}
    </NavLink>
  );
}
const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="space-y-1">
    <p className="px-3 pt-4 pb-1 text-xs font-bold text-blue-300">{title}</p>
    {children}
  </div>
);

export function Layout({ children }: { children: ReactNode }) {
  const admin = useAdmin();
  const qc = useQueryClient();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  // Platform names come from the database, so the menu follows any rename at once.
  const platforms = useQuery({ queryKey: ['platforms'], queryFn: () => api.get<Platform[]>('/platforms') });

  async function logout() {
    await api.post('/auth/logout');
    qc.setQueryData(['me'], null);
  }

  const nav = (
    <nav className="flex h-full flex-col gap-1 overflow-y-auto p-3" key={loc.pathname} aria-label="القائمة الرئيسية">
      <div className="px-3 py-4">
        <p className="text-lg font-extrabold text-white">إدارة الاشتراكات</p>
        <p className="text-xs text-blue-200">{admin.name}</p>
      </div>
      <Item to="/" end>لوحة المعلومات</Item>
      <Item to="/users">المستخدمون</Item>
      <Group title="المنصات التحليلية">
        <Item to="/platforms">إدارة المنصات التحليلية</Item>
        {platforms.data?.map((p) => <Item key={p.id} to={`/services/${p.id}/plans`}>باقات {p.display_name}</Item>)}
        {platforms.data?.map((p) => <Item key={`a${p.id}`} to={`/platforms/${p.id}/accounts`}>حسابات {p.display_name}</Item>)}
        <Item to="/tasks">المهام اليدوية</Item>
      </Group>
      <Group title="Telegram">
        <Item to="/telegram">قروبات وباقات Telegram</Item>
      </Group>
      <Group title="المتجر">
        <Item to="/products">منتجات سلة</Item>
        <Item to="/bundles">الباقات الشاملة</Item>
      </Group>
      <Group title="النظام">
        <Item to="/settings">الإعدادات والتكامل</Item>
        <Item to="/audit">سجل العمليات</Item>
      </Group>
      <button onClick={logout} className="mt-auto min-h-11 rounded-lg px-3 text-start text-sm font-semibold text-blue-100 hover:bg-navy-800">تسجيل الخروج</button>
    </nav>
  );

  return (
    <div className="min-h-screen md:grid md:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-screen bg-navy-900 md:block">{nav}</aside>
      <header className="flex items-center justify-between bg-navy-900 px-4 py-2 md:hidden">
        <span className="font-extrabold text-white">إدارة الاشتراكات</span>
        <button onClick={() => setOpen(true)} aria-label="فتح القائمة" className="grid size-11 place-items-center rounded-lg text-2xl text-white">☰</button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setOpen(false)}>
          <div className="absolute inset-0 bg-navy-950/50" />
          <aside className="absolute inset-y-0 right-0 w-72 bg-navy-900" onClick={(e) => e.stopPropagation()}>{nav}</aside>
        </div>
      )}
      <main className="mx-auto w-full max-w-7xl p-4 md:p-8" onClick={() => open && setOpen(false)}>{children}</main>
    </div>
  );
}
