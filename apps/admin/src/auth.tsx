import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { api, type Admin } from './api';
import { Loading } from './components/ui';
import { Login } from './pages/Login';

const Ctx = createContext<Admin | null>(null);
export const useAdmin = () => useContext(Ctx)!;
export const useCan = () => {
  const a = useAdmin();
  return (p: string) => a.permissions.includes('*') || a.permissions.includes(p);
};

export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Admin>('/auth/me'), retry: false });
  useEffect(() => {
    const h = () => qc.setQueryData(['me'], null);
    window.addEventListener('session-expired', h);
    return () => window.removeEventListener('session-expired', h);
  }, [qc]);
  if (me.isLoading) return <Loading />;
  if (!me.data) return <Login />;
  return <Ctx.Provider value={me.data}>{children}</Ctx.Provider>;
}
