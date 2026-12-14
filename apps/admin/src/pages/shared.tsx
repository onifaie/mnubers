import { useQuery } from '@tanstack/react-query';
import { api, duration, money, type Plan, type Platform, type ServiceRef, type TelegramService } from '../api';
import { Select } from '../components/ui';

/** Every sellable service: both platforms and all Telegram services. */
export function useServices() {
  const p = useQuery({ queryKey: ['platforms'], queryFn: () => api.get<Platform[]>('/platforms') });
  const t = useQuery({ queryKey: ['telegram'], queryFn: () => api.get<TelegramService[]>('/telegram/services') });
  const list: (ServiceRef & { group: string })[] = [
    ...(p.data ?? []).map((s) => ({ id: s.id, code: s.code, type: 'analytical_platform' as const, display_name: s.display_name, group: 'المنصات التحليلية' })),
    ...(t.data ?? []).map((s) => ({ id: s.id, code: s.code, type: 'telegram' as const, display_name: s.display_name, group: 'Telegram' })),
  ];
  return { list, loading: p.isLoading || t.isLoading };
}

export function usePlans(serviceId: string | undefined) {
  return useQuery({
    queryKey: ['plans', serviceId, false],
    queryFn: () => api.get<{ plans: Plan[] }>(`/services/${serviceId}/plans`),
    enabled: !!serviceId,
  });
}

export function ServiceSelect({ value, onChange, services }: { value: string; onChange: (v: string) => void; services: ReturnType<typeof useServices>['list'] }) {
  const groups = [...new Set(services.map((s) => s.group))];
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">اختر الخدمة</option>
      {groups.map((g) => <optgroup key={g} label={g}>{services.filter((s) => s.group === g).map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}</optgroup>)}
    </Select>
  );
}

export function PlanSelect({ serviceId, value, onChange }: { serviceId: string; value: string; onChange: (v: string, plan?: Plan) => void }) {
  const q = usePlans(serviceId || undefined);
  return (
    <Select value={value} disabled={!serviceId || q.isLoading} onChange={(e) => onChange(e.target.value, q.data?.plans.find((p) => p.id === e.target.value))}>
      <option value="">{serviceId ? 'اختر الباقة' : 'اختر الخدمة أولاً'}</option>
      {q.data?.plans.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.name} · {duration(p.duration_value, p.duration_unit)} · {money(p.price, p.currency)}</option>)}
    </Select>
  );
}
