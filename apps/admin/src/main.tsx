import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './index.css';
import { AuthGate } from './auth';
import { ToastProvider } from './components/ui';
import { Layout } from './layout';
import { AccountDetail, Accounts, Tasks } from './pages/Accounts';
import { Audit } from './pages/Audit';
import { Settings } from './pages/Settings';
import { UserDetail, Users } from './pages/Users';
import { Bundles } from './pages/Bundles';
import { Dashboard } from './pages/Dashboard';
import { Plans } from './pages/Plans';
import { Platforms } from './pages/Platforms';
import { Products } from './pages/Products';
import { Telegram } from './pages/Telegram';

const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <AuthGate>
          <BrowserRouter>
            <Layout>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/platforms" element={<Platforms />} />
                <Route path="/services/:serviceId/plans" element={<Plans />} />
                <Route path="/telegram" element={<Telegram />} />
                <Route path="/products" element={<Products />} />
                <Route path="/bundles" element={<Bundles />} />
                <Route path="/audit" element={<Audit />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/users" element={<Users />} />
                <Route path="/users/:id" element={<UserDetail />} />
                <Route path="/platforms/:serviceId/accounts" element={<Accounts />} />
                <Route path="/accounts/:id" element={<AccountDetail />} />
                <Route path="/tasks" element={<Tasks />} />
                <Route path="*" element={<p>الصفحة غير موجودة</p>} />
              </Routes>
            </Layout>
          </BrowserRouter>
        </AuthGate>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
