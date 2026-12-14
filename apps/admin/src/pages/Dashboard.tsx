import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type Platform, type TelegramService } from '../api';
import { Card, ErrorBox, Loading, PageHeader } from '../components/ui';

/** Phase 3 summary; sales and revenue widgets arrive with orders in phases 6–11. */
export function Dashboard() {
  const platforms = useQuery({ queryKey: ['platforms'], queryFn: () => api.get<Platform[]>('/platforms') });
  const tg = useQuery({ queryKey: ['telegram'], queryFn: () => api.get<TelegramService[]>('/telegram/services') });
  if (platforms.isLoading || tg.isLoading) return <Loading />;
  const tiles: { label: string; value: number; to: string; tone?: string }[] = [
    ...(platforms.data ?? []).map((p) => ({ label: `مشتركو ${p.display_name}`, value: p.stats.active_subscriptions, to: `/services/${p.id}/plans` })),
    { label: 'مشتركو Telegram', value: (tg.data ?? []).reduce((n, s) => n + s.active_subscriptions, 0), to: '/telegram' },
    { label: 'قريبة من الانتهاء', value: (platforms.data ?? []).reduce((n, p) => n + p.stats.expiring_soon, 0), to: '/platforms', tone: 'text-orange-700' },
    { label: 'موقوفة', value: (platforms.data ?? []).reduce((n, p) => n + p.stats.suspended_subscriptions, 0), to: '/platforms', tone: 'text-slate-600' },
  ];
  return (
    <>
      <PageHeader title="لوحة المعلومات" subtitle="الإحصائيات الحالية للاشتراكات. المبيعات والإيرادات تظهر بعد ربط سلة." />
      <ErrorBox error={platforms.error ?? tg.error} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {tiles.map((t) => (
          <Link key={t.label} to={t.to}>
            <Card className="h-full transition hover:border-brand">
              <p className="text-sm font-semibold text-slate-600">{t.label}</p>
              <p className={`mt-1 text-4xl font-extrabold ${t.tone ?? 'text-navy-900'}`}>{t.value.toLocaleString('ar-SA-u-nu-latn')}</p>
            </Card>
          </Link>
        ))}
      </div>
    </>
  );
}
