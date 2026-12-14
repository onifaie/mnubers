import type { INestApplication } from '@nestjs/common';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAdmin, login, resetDb, sqlq, startApp } from './setup';
import { AccountsService } from '../src/modules/accounts/accounts.service';
import { SecretsService } from '../src/modules/settings/secrets.service';
import { UsersService } from '../src/modules/users/users.service';

/**
 * A stand-in for a platform that implements docs/platform-api-contract.md, so the HTTP adapter is
 * exercised over real HTTP. Production code has no fake path: this server exists only in tests.
 */
interface Call { method: string; url: string; auth?: string; idem?: string; body: Record<string, unknown> }
function fakePlatform() {
  const calls: Call[] = [];
  const accounts = new Map<string, { id: string; username: string; status: string; access_until: string | null; external_ref: string }>();
  let down = false;
  const server: Server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    calls.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, idem: req.headers['idempotency-key'] as string, body });
    const send = (code: number, data?: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(data ? JSON.stringify(data) : ''); };
    if (down) return send(503, { error: 'maintenance' });
    if (req.headers.authorization !== 'Bearer platform-key') return send(401, { error: 'bad key' });
    const u = new URL(req.url!, 'http://x');
    if (req.method === 'GET' && u.pathname === '/accounts') {
      const a = [...accounts.values()].find((x) => x.external_ref === u.searchParams.get('external_ref'));
      return a ? send(200, a) : send(404, { error: 'not found' });
    }
    if (req.method === 'POST' && u.pathname === '/accounts') {
      const id = `acc_${accounts.size + 1}`;
      accounts.set(id, { id, username: body.username, status: 'active', access_until: body.access_until, external_ref: body.external_ref });
      return send(201, accounts.get(id));
    }
    const m = u.pathname.match(/^\/accounts\/([^/]+)(\/reset-password)?$/);
    if (m && accounts.has(m[1])) {
      if (req.method === 'PATCH') Object.assign(accounts.get(m[1])!, body);
      return send(200, accounts.get(m[1]));
    }
    send(404);
  });
  return {
    calls, accounts,
    setDown: (v: boolean) => { down = v; },
    start: () => new Promise<string>((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}

let app: INestApplication;
let owner: Awaited<ReturnType<typeof login>>;
let manager: Awaited<ReturnType<typeof login>>;
let p1: string;
let p2: string;
let users: UsersService;
let accounts: AccountsService;
const platform = fakePlatform();

beforeAll(async () => {
  await resetDb();
  await addAdmin('owner@test.local', 'owner');
  await addAdmin('manager@test.local', 'manager');
  app = await startApp();
  owner = await login(app, 'owner@test.local');
  manager = await login(app, 'manager@test.local');
  users = app.get(UsersService);
  accounts = app.get(AccountsService);
  const list = (await owner.get('/api/platforms')).body;
  p1 = list.find((p: { code: string }) => p.code === 'platform_1').id;
  p2 = list.find((p: { code: string }) => p.code === 'platform_2').id;
});
afterAll(async () => {
  await app?.close();
  await platform.stop().catch(() => {});
});

describe('integration keys entered from the dashboard', () => {
  it('rejects a malformed bot token and stores a valid one encrypted, returning only its last 4 characters', async () => {
    expect((await owner.put('/api/settings/integrations/telegram.bot_token').send({ value: 'nope' })).status).toBe(400);
    const token = '1234567890:AAH-abcdefghijklmnopqrstuvwxyz_0123';
    const r = await owner.put('/api/settings/integrations/telegram.bot_token').send({ value: token });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ is_set: true, last4: '0123' });
    const list = await owner.get('/api/settings/integrations');
    expect(JSON.stringify(list.body)).not.toContain('abcdefghij');
    const [row] = await sqlq<{ ciphertext: Buffer }>(`SELECT ciphertext FROM integration_secrets WHERE key='telegram.bot_token'`);
    expect(row.ciphertext.toString('latin1')).not.toContain('abcdefghij');
    expect(await app.get(SecretsService).get('telegram.bot_token')).toBe(token);
    const audit = await sqlq(`SELECT after FROM audit_logs WHERE action='settings.secret.set'`);
    expect(JSON.stringify(audit)).not.toContain('abcdefghij');
  });

  it('generates the webhook secret server-side but refuses to generate Salla keys', async () => {
    expect((await owner.post('/api/settings/integrations/telegram.webhook_secret/generate')).body.is_set).toBe(true);
    expect((await owner.post('/api/settings/integrations/salla.client_secret/generate')).status).toBe(400);
  });

  it('lets a manager see which keys are set but not change them', async () => {
    expect((await manager.get('/api/settings/integrations')).status).toBe(200);
    expect((await manager.put('/api/settings/integrations/salla.webhook_secret').send({ value: 'abcdefghijk' })).status).toBe(403);
  });

  it('validates plain settings', async () => {
    expect((await owner.put('/api/settings/salla.paid_status_slugs').send({ value: ['completed', 'delivered'] })).status).toBe(200);
    expect((await owner.put('/api/settings/purchase.session_ttl_minutes').send({ value: 1 })).status).toBe(400);
    expect((await owner.put('/api/settings/unknown.key').send({ value: 1 })).status).toBe(404);
  });
});

describe('customers', () => {
  it('registers by Telegram user id and refreshes the username without duplicating', async () => {
    const a = await users.upsertFromTelegram({ id: 7001, username: 'old_name', first_name: 'سارة' });
    const b = await users.upsertFromTelegram({ id: 7001, username: 'new_name', first_name: 'سارة', last_name: 'العتيبي' });
    expect(b.id).toBe(a.id);
    expect(b.telegram_username).toBe('new_name');
    expect(await sqlq(`SELECT 1 FROM users WHERE telegram_user_id = 7001`)).toHaveLength(1);
  });

  it('refuses bots and accepts a shared phone only when it is the sender\'s own contact', async () => {
    await expect(users.upsertFromTelegram({ id: 9, is_bot: true })).rejects.toThrow();
    expect(await users.setVerifiedPhone('7001', 9999, '966500000000')).toBe(false);
    expect(await users.setVerifiedPhone('7001', 7001, '966 50 000 0000')).toBe(true);
    expect((await users.findByTelegramId('7001'))!.phone_e164).toBe('+966500000000');
  });

  it('finds a customer by @username, Telegram id, name and Salla order number', async () => {
    const u = (await users.findByTelegramId('7001'))!;
    await sqlq(`INSERT INTO salla_orders (salla_order_id, reference_id, user_id) VALUES (555001, '88123', $1)`, [u.id]);
    for (const q of ['@new_name', '7001', 'العتيبي', '88123', '555001']) {
      const r = await owner.get(`/api/users?q=${encodeURIComponent(q)}`);
      expect(r.body.rows.map((x: { id: string }) => x.id), q).toEqual([u.id]);
    }
    expect((await owner.get('/api/users?q=nobody')).body.total).toBe(0);
  });

  it('shows each service separately on the customer profile', async () => {
    const u = (await users.findByTelegramId('7001'))!;
    const [plan1] = await sqlq<{ id: string }>(`INSERT INTO plans (service_id,name,duration_value,duration_unit,price) VALUES ($1,'شهر',1,'month',100) RETURNING id`, [p1]);
    const [plan2] = await sqlq<{ id: string }>(`INSERT INTO plans (service_id,name,duration_value,duration_unit,price) VALUES ($1,'سنة',1,'year',900) RETURNING id`, [p2]);
    await sqlq(`INSERT INTO subscriptions (user_id,service_id,plan_id,status,starts_at,ends_at,plan_name_snapshot) VALUES ($1,$2,$3,'active',now(),now()+interval '10 days','شهر')`, [u.id, p1, plan1.id]);
    await sqlq(`INSERT INTO subscriptions (user_id,service_id,plan_id,status,starts_at,ends_at,plan_name_snapshot) VALUES ($1,$2,$3,'expired',now()-interval '2 years',now()-interval '1 year','سنة')`, [u.id, p2, plan2.id]);
    const r = await owner.get(`/api/users/${u.id}`);
    const byService = Object.fromEntries(r.body.subscriptions.map((s: { service_id: string; status: string; remaining_days: number | null }) => [s.service_id, s]));
    expect(byService[p1]).toMatchObject({ status: 'active', remaining_days: 10 });
    expect(byService[p2]).toMatchObject({ status: 'expired', remaining_days: null });
    expect(r.body.orders).toHaveLength(1);
  });

  it('requires a reason to block a customer and logs it', async () => {
    const u = (await users.findByTelegramId('7001'))!;
    expect((await owner.post(`/api/users/${u.id}/block`).send({})).status).toBe(400);
    expect((await owner.post(`/api/users/${u.id}/block`).send({ reason: 'احتيال في الدفع' })).body.status).toBe('blocked');
    expect((await owner.post(`/api/users/${u.id}/unblock`)).body.status).toBe('active');
  });
});

describe('platform accounts: manual mode (no API yet)', () => {
  let userId: string;
  let accountId: string;
  beforeAll(async () => {
    userId = (await users.upsertFromTelegram({ id: 8001, username: 'khalid' })).id;
  });

  it('creates an account record, a temporary password and one admin task, even when called twice', async () => {
    const until = new Date(Date.now() + 90 * 86400_000);
    const a = await accounts.ensureAccount(userId, p2, until);
    const b = await accounts.ensureAccount(userId, p2, until);
    expect(a).toMatchObject({ outcome: 'manual_pending', username: 'tg8001' });
    expect(b.accountId).toBe(a.accountId);
    accountId = a.accountId;
    expect(await sqlq(`SELECT 1 FROM platform_accounts WHERE user_id=$1`, [userId])).toHaveLength(1);
    expect(await sqlq(`SELECT 1 FROM integration_tasks WHERE account_id=$1 AND kind='platform.create'`, [accountId])).toHaveLength(1);
    expect(await sqlq(`SELECT 1 FROM platform_account_credentials WHERE account_id=$1`, [accountId])).toHaveLength(1);
    const tasks = (await owner.get(`/api/tasks?service_id=${p2}`)).body;
    expect(tasks[0]).toMatchObject({ kind: 'platform.create', username: 'tg8001' });
    expect(JSON.stringify(tasks)).not.toMatch(/password"?:/);
  });

  it('reveals the temporary password only to the owner, and logs it', async () => {
    expect((await manager.post(`/api/platform-accounts/${accountId}/reveal-password`)).status).toBe(403);
    const r = await owner.post(`/api/platform-accounts/${accountId}/reveal-password`);
    expect(r.body.password).toMatch(/^[A-Za-z0-9]{16}$/);
    const [log] = await sqlq<{ n: number }>(`SELECT count(*)::int n FROM audit_logs WHERE action='account.reveal_password'`);
    expect(log.n).toBe(1);
    expect(JSON.stringify(await sqlq('SELECT before, after FROM audit_logs'))).not.toContain(r.body.password);
  });

  it('activates the account when the admin completes the task with the platform account id', async () => {
    const task = (await owner.get(`/api/tasks?service_id=${p2}`)).body[0];
    expect((await owner.post(`/api/tasks/${task.id}/complete`).send({})).status).toBe(400);
    expect((await owner.post(`/api/tasks/${task.id}/complete`).send({ external_account_id: 'P2-77' })).status).toBe(200);
    expect((await accounts.get(accountId)).status).toBe('active');
    expect((await owner.get(`/api/tasks?service_id=${p2}`)).body).toHaveLength(0);
  });

  it('refuses to link a platform account id that already belongs to another customer', async () => {
    const other = (await users.upsertFromTelegram({ id: 8002 })).id;
    const r = await accounts.ensureAccount(other, p2, null);
    const task = (await owner.get(`/api/tasks?service_id=${p2}`)).body.find((t: { account_id: string }) => t.account_id === r.accountId);
    const res = await owner.post(`/api/tasks/${task.id}/complete`).send({ external_account_id: 'P2-77' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].path).toBe('external_account_id');
    await sqlq(`UPDATE integration_tasks SET status='done' WHERE id=$1`, [task.id]);
  });

  it('extends an existing account instead of creating a second one', async () => {
    const r = await accounts.ensureAccount(userId, p2, new Date(Date.now() + 180 * 86400_000));
    expect(r).toMatchObject({ outcome: 'manual_pending', accountId });
    const open = (await owner.get(`/api/tasks?service_id=${p2}`)).body;
    expect(open.map((t: { kind: string }) => t.kind)).toEqual(['platform.extend']);
  });
});

describe('platform accounts: API mode (generic HTTP adapter)', () => {
  let userId: string;
  beforeAll(async () => {
    const url = await platform.start();
    await owner.put(`/api/platforms/${p1}/connection`).send({ base_url: url, mode: 'api', secret: 'platform-key' });
    userId = (await users.upsertFromTelegram({ id: 9001, username: 'noura' })).id;
  });
  beforeEach(() => platform.setDown(false));

  it('creates the account on platform 1 only, with bearer key and idempotency key, and keeps the password encrypted', async () => {
    const until = new Date(Date.now() + 30 * 86400_000);
    const r = await accounts.ensureAccount(userId, p1, until);
    expect(r).toMatchObject({ outcome: 'created', username: 'tg9001' });
    const create = platform.calls.find((c) => c.method === 'POST')!;
    expect(create.auth).toBe('Bearer platform-key');
    expect(create.idem).toBe(`create:${r.accountId}`);
    expect(create.body).toMatchObject({ external_ref: '9001', username: 'tg9001', must_change_password: true });
    const password = create.body.password as string;
    const [cred] = await sqlq<{ password_ciphertext: Buffer }>(`SELECT password_ciphertext FROM platform_account_credentials WHERE account_id=$1`, [r.accountId]);
    expect(cred.password_ciphertext.toString('latin1')).not.toContain(password);
    expect((await accounts.revealCredential(r.accountId))!.password).toBe(password);
    // platform 2 untouched
    expect(await sqlq(`SELECT 1 FROM platform_accounts WHERE user_id=$1 AND service_id=$2`, [userId, p2])).toHaveLength(0);
  });

  it('renews by extending the same remote account, never creating a duplicate', async () => {
    const before = platform.calls.filter((c) => c.method === 'POST').length;
    const until = new Date(Date.now() + 120 * 86400_000);
    const r = await accounts.ensureAccount(userId, p1, until);
    expect(r.outcome).toBe('extended');
    expect(platform.calls.filter((c) => c.method === 'POST')).toHaveLength(before);
    expect(platform.accounts.get('acc_1')!.access_until).toBe(until.toISOString());
  });

  it('adopts an account that already exists on the platform instead of creating another', async () => {
    platform.accounts.set('acc_legacy', { id: 'acc_legacy', username: 'legacy_user', status: 'active', access_until: null, external_ref: '9002' });
    const u = await users.upsertFromTelegram({ id: 9002 });
    const r = await accounts.ensureAccount(u.id, p1, new Date(Date.now() + 86400_000));
    expect(r).toMatchObject({ outcome: 'extended', username: 'tg9002' });
    const [row] = await sqlq<{ external_account_id: string }>(`SELECT external_account_id FROM platform_accounts WHERE user_id=$1`, [u.id]);
    expect(row.external_account_id).toBe('acc_legacy');
  });

  it('marks the account failed and retryable when the platform is down, without leaking the password', async () => {
    platform.setDown(true);
    const u = await users.upsertFromTelegram({ id: 9003 });
    const r = await accounts.ensureAccount(u.id, p1, null);
    expect(r).toMatchObject({ outcome: 'failed', retryable: true });
    const [row] = await sqlq<{ status: string; last_error: string }>(`SELECT status, last_error FROM platform_accounts WHERE user_id=$1`, [u.id]);
    expect(row.status).toBe('failed');
    expect(row.last_error).toContain('503');
    // recovers on the next attempt
    platform.setDown(false);
    expect((await accounts.ensureAccount(u.id, p1, null)).outcome).toBe('created');
  });

  it('disables only on the platform the admin chose', async () => {
    const acc = (await sqlq<{ id: string }>(`SELECT id FROM platform_accounts WHERE user_id=$1 AND service_id=$2`, [userId, p1]))[0];
    const r = await owner.post(`/api/platform-accounts/${acc.id}/disable`).send({ reason: 'طلب العميل' });
    expect(r.body.outcome).toBe('done');
    expect(platform.accounts.get('acc_1')!.status).toBe('disabled');
    const list = (await owner.get(`/api/platforms/${p1}/accounts?status=disabled`)).body;
    expect(list.rows.map((x: { id: string }) => x.id)).toEqual([acc.id]);
  });

  it('wipes temporary passwords once they expire', async () => {
    await sqlq(`UPDATE platform_account_credentials SET expires_at = now() - interval '1 minute'`);
    expect(await accounts.purgeExpiredCredentials()).toBeGreaterThan(0);
    expect(await sqlq(`SELECT 1 FROM platform_account_credentials WHERE password_ciphertext IS NOT NULL`)).toHaveLength(0);
  });
});
