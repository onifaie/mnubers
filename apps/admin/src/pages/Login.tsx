import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, ApiError, type Admin } from '../api';
import { Button, ErrorBox, Field, Input } from '../components/ui';

export function Login() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      qc.setQueryData(['me'], await api.post<Admin>('/auth/login', { email, password }));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? new Error('محاولات كثيرة، حاول بعد قليل') : err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid min-h-screen place-items-center bg-navy-900 p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-7 shadow-xl">
        <div>
          <h1 className="text-2xl font-extrabold text-navy-900">لوحة إدارة الاشتراكات</h1>
          <p className="text-sm text-slate-600">سجّل الدخول بحساب المدير</p>
        </div>
        <ErrorBox error={error} />
        <Field label="البريد الإلكتروني"><Input type="email" dir="ltr" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="كلمة المرور"><Input type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Button type="submit" loading={busy} className="w-full">دخول</Button>
      </form>
    </div>
  );
}
