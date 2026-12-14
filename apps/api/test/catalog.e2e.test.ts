import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAdmin, login, resetDb, sqlq, startApp } from './setup';
import { decrypt } from '../src/common/crypto';

let app: INestApplication;
let owner: Awaited<ReturnType<typeof login>>;
let p1: string;
let p2: string;

beforeAll(async () => {
  await resetDb();
  await addAdmin('owner@test.local', 'owner');
  await addAdmin('viewer@test.local', 'viewer');
  await addAdmin('manager@test.local', 'manager');
  app = await startApp();
  owner = await login(app, 'owner@test.local');
  const platforms = (await owner.get('/api/platforms')).body;
  p1 = platforms.find((p: { code: string }) => p.code === 'platform_1').id;
  p2 = platforms.find((p: { code: string }) => p.code === 'platform_2').id;
});
afterAll(async () => app?.close());

describe('auth', () => {
  it('rejects requests without a session', async () => {
    expect((await request(app.getHttpServer()).get('/api/platforms')).status).toBe(401);
  });
  it('rejects a wrong password with the same message as an unknown email', async () => {
    const a = await request(app.getHttpServer()).post('/api/auth/login').send({ email: 'owner@test.local', password: 'nope' });
    const b = await request(app.getHttpServer()).post('/api/auth/login').send({ email: 'ghost@test.local', password: 'nope' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.message).toBe(b.body.message);
  });
  it('sets an httpOnly cookie and returns the admin', async () => {
    const r = await request(app.getHttpServer()).post('/api/auth/login').send({ email: 'owner@test.local', password: 'correct-horse-battery' });
    expect(r.status).toBe(200);
    expect(String(r.headers['set-cookie'])).toMatch(/HttpOnly/);
    expect(r.body.role).toBe('owner');
  });
});

describe('platforms', () => {
  it('lists the two seeded platforms with stats', async () => {
    const r = await owner.get('/api/platforms');
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(2);
    expect(r.body[0].stats).toMatchObject({ subscribers: 0, active_accounts: 0, plans_count: 0 });
  });

  it('renames platform 1 without changing its id/code, its subscriptions or platform 2', async () => {
    // an existing customer subscription on platform 1
    const [plan] = await sqlq<{ id: string }>(`INSERT INTO plans (service_id,name,duration_value,duration_unit,price) VALUES ($1,'شهر',1,'month',100) RETURNING id`, [p1]);
    const [u] = await sqlq<{ id: string }>(`INSERT INTO users (telegram_user_id) VALUES (555) RETURNING id`);
    await sqlq(`INSERT INTO subscriptions (user_id,service_id,plan_id,status,starts_at,ends_at,plan_name_snapshot) VALUES ($1,$2,$3,'active',now(),now()+interval '30 days','شهر')`, [u.id, p1, plan.id]);

    const r = await owner.patch(`/api/platforms/${p1}`).send({ display_name: 'منصة Majed Pro', login_url: 'https://majed.example/login' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: p1, code: 'platform_1', display_name: 'منصة Majed Pro', login_url: 'https://majed.example/login' });
    expect(r.body.stats.active_subscriptions).toBe(1);

    const other = (await owner.get(`/api/platforms/${p2}`)).body;
    expect(other.display_name).toBe('المنصة التحليلية الثانية');
    const subs = await sqlq(`SELECT s.id FROM subscriptions s WHERE s.service_id = $1`, [p1]);
    expect(subs).toHaveLength(1);
  });

  it('validates input', async () => {
    const r = await owner.patch(`/api/platforms/${p1}`).send({ website_url: 'not a url', unknown: 1 });
    expect(r.status).toBe(400);
  });

  it('stores the API secret encrypted and never returns it', async () => {
    const r = await owner.put(`/api/platforms/${p1}/connection`).send({ base_url: 'https://api.majed.example', mode: 'api', secret: 's3cr3t-key', capabilities: { create: true } });
    expect(r.status).toBe(200);
    expect(r.body.has_secret).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain('s3cr3t');
    const [row] = await sqlq<{ secret_ciphertext: Buffer }>(`SELECT secret_ciphertext FROM platform_api_connections WHERE service_id=$1`, [p1]);
    expect(row.secret_ciphertext.toString('utf8')).not.toContain('s3cr3t');
    expect(decrypt(row.secret_ciphertext, process.env.ENCRYPTION_KEY!)).toBe('s3cr3t-key');
    const [audit] = await sqlq<{ after: unknown }>(`SELECT after FROM audit_logs WHERE action='platform.connection.update'`);
    expect(JSON.stringify(audit.after)).not.toContain('s3cr3t');
  });

  it('refuses a logo that is not an image', async () => {
    const r = await owner.put(`/api/platforms/${p1}/logo`).attach('file', Buffer.from('<svg/>'), { filename: 'x.png', contentType: 'image/png' });
    expect(r.status).toBe(400);
  });

  it('accepts a PNG logo', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const r = await owner.put(`/api/platforms/${p1}/logo`).attach('file', png, { filename: 'l.png', contentType: 'image/png' });
    expect(r.status).toBe(200);
    expect(r.body.logo_path).toMatch(/^\/uploads\/logos\/.+\.png$/);
  });
});

describe('plans per platform are independent', () => {
  let plan1: string;
  it('creates plans on each platform and lists each platform only its own', async () => {
    const a = await owner.post(`/api/services/${p1}/plans`).send({ name: 'ثلاثة أشهر', duration_value: 3, duration_unit: 'month', price: 250 });
    expect(a.status).toBe(201);
    plan1 = a.body.id;
    await owner.post(`/api/services/${p2}/plans`).send({ name: 'سنة', duration_value: 1, duration_unit: 'year', price: 900 });
    const l1 = (await owner.get(`/api/services/${p1}/plans`)).body.plans.map((p: { name: string }) => p.name);
    const l2 = (await owner.get(`/api/services/${p2}/plans`)).body.plans.map((p: { name: string }) => p.name);
    expect(l1).toContain('ثلاثة أشهر');
    expect(l1).not.toContain('سنة');
    expect(l2).toEqual(['سنة']);
  });

  it('rejects a zero duration and a negative price', async () => {
    const r = await owner.post(`/api/services/${p1}/plans`).send({ name: 'x', duration_value: 0, duration_unit: 'day', price: -1 });
    expect(r.status).toBe(400);
    expect(r.body.errors.map((e: { path: string }) => e.path).sort()).toEqual(['duration_value', 'price']);
  });

  it('renaming a plan does not change the snapshot on existing subscriptions', async () => {
    await owner.patch(`/api/plans/${plan1}`).send({ name: 'ربع سنوي' });
    const [s] = await sqlq<{ plan_name_snapshot: string }>(`SELECT plan_name_snapshot FROM subscriptions LIMIT 1`);
    expect(s.plan_name_snapshot).toBe('شهر');
  });

  it('archives a plan: hidden by default, kept in history', async () => {
    const r = await owner.post(`/api/plans/${plan1}/archive`);
    expect(r.status).toBe(200);
    expect((await owner.get(`/api/services/${p1}/plans`)).body.plans.map((p: { id: string }) => p.id)).not.toContain(plan1);
    expect((await owner.get(`/api/services/${p1}/plans?archived=true`)).body.plans.map((p: { id: string }) => p.id)).toContain(plan1);
    await owner.post(`/api/plans/${plan1}/restore`);
  });

  it('reorders only plans of the same service', async () => {
    const p2plans = (await owner.get(`/api/services/${p2}/plans`)).body.plans;
    const r = await owner.put(`/api/services/${p1}/plans/order`).send({ ids: [p2plans[0].id] });
    expect(r.status).toBe(404);
  });
});

describe('Salla products and bundles', () => {
  let p1Plan: string;
  let p2Plan: string;
  let tg: string;
  let tgPlan: string;

  beforeAll(async () => {
    p1Plan = (await owner.get(`/api/services/${p1}/plans`)).body.plans.find((p: { price: string }) => p.price === '250.00').id;
    p2Plan = (await owner.get(`/api/services/${p2}/plans`)).body.plans[0].id;
    tg = (await owner.post('/api/telegram/services').send({ code: 'tg_vip', display_name: 'قروب VIP' })).body.id;
    tgPlan = (await owner.post(`/api/services/${tg}/plans`).send({ name: 'ثلاثة أشهر', duration_value: 3, duration_unit: 'month', price: 150 })).body.id;
  });

  it('maps product 101 to platform 1 and defaults its price to the plan price', async () => {
    const r = await owner.post('/api/products').send({ salla_product_id: 101, service_id: p1, plan_id: p1Plan });
    expect(r.status).toBe(201);
    expect(r.body.expected_price).toBe('250.00');
  });

  it('refuses a plan from another service (no mixing platform 1 and 2)', async () => {
    const r = await owner.post('/api/products').send({ salla_product_id: 201, service_id: p1, plan_id: p2Plan });
    expect(r.status).toBe(400);
  });

  it('refuses a Salla product mapped twice', async () => {
    const r = await owner.post('/api/products').send({ salla_product_id: 101, service_id: p1, plan_id: p1Plan });
    expect(r.status).toBe(409);
  });

  it('allows the same Salla product with different variants', async () => {
    const r = await owner.post('/api/products').send({ salla_product_id: 101, salla_variant_id: 7, service_id: p1, plan_id: p1Plan });
    expect(r.status).toBe(201);
  });

  it('refuses a coupon floor above the price', async () => {
    const r = await owner.post('/api/products').send({ salla_product_id: 300, service_id: p2, plan_id: p2Plan, allow_coupons: true, min_paid_amount: 1000 });
    expect(r.status).toBe(400);
  });

  it('creates a VIP bundle with three independent items and a per-item duration', async () => {
    const r = await owner.post('/api/bundles').send({
      name: 'VIP الشاملة',
      product: { salla_product_id: 900, expected_price: 1000 },
      items: [
        { service_id: p1, plan_id: p1Plan },
        { service_id: p2, plan_id: p2Plan, override_duration_value: 3, override_duration_unit: 'month' },
        { service_id: tg, plan_id: tgPlan },
      ],
    });
    expect(r.status).toBe(201);
    const list = (await owner.get('/api/bundles')).body;
    expect(list[0].items).toHaveLength(3);
  });

  it('refuses a bundle that lists one service twice', async () => {
    const r = await owner.post('/api/bundles').send({
      name: 'x', product: { salla_product_id: 901, expected_price: 10 },
      items: [{ service_id: p1, plan_id: p1Plan }, { service_id: p1, plan_id: p1Plan }],
    });
    expect(r.status).toBe(400);
  });
});

describe('Telegram groups', () => {
  it('adds a channel to a Telegram service and rejects a malformed chat id', async () => {
    const tg = (await owner.get('/api/telegram/services')).body[0];
    expect((await owner.post(`/api/telegram/services/${tg.id}/groups`).send({ chat_id: '-1001234567890', chat_type: 'channel', title: 'التوصيات' })).status).toBe(201);
    expect((await owner.post(`/api/telegram/services/${tg.id}/groups`).send({ chat_id: 'abc', chat_type: 'channel' })).status).toBe(400);
    expect((await owner.get('/api/telegram/services')).body[0].groups).toHaveLength(1);
  });
});

describe('roles and audit', () => {
  it('lets a viewer read but not write', async () => {
    const viewer = await login(app, 'viewer@test.local');
    expect((await viewer.get('/api/platforms')).status).toBe(200);
    expect((await viewer.patch(`/api/platforms/${p1}`).send({ display_name: 'x' })).status).toBe(403);
  });

  it('keeps API secrets to the owner: a manager cannot change them', async () => {
    const manager = await login(app, 'manager@test.local');
    expect((await manager.put(`/api/platforms/${p1}/connection`).send({ secret: 'x' })).status).toBe(403);
  });

  it('records the rename with before and after', async () => {
    const r = await owner.get(`/api/audit?entity_type=service&entity_id=${p1}`);
    const rename = r.body.find((e: { action: string }) => e.action === 'platform.update');
    expect(rename.before.display_name).toBe('المنصة التحليلية الأولى');
    expect(rename.after.display_name).toBe('منصة Majed Pro');
    expect(rename.admin_name).toBe('owner@test.local');
  });

  it('cannot alter the audit log', async () => {
    await expect(sqlq('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
  });
});
