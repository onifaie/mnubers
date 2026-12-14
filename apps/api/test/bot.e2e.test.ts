import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addAdmin, login, resetDb, sqlq, startApp } from './setup';
import { BotApi } from '../src/modules/bot/bot-api.provider';
import { AccountsService } from '../src/modules/accounts/accounts.service';
import type { TelegramApi } from '../src/modules/bot/telegram.client';

/** Records every Bot API call instead of sending it to Telegram (tests only). */
const calls: { method: string; params: any }[] = [];
const fakeTelegram: TelegramApi = {
  async call<T>(method: string, params: any): Promise<T> {
    calls.push({ method, params });
    const r: unknown =
      method === 'getMe' ? { id: 42, username: 'demo_subs_bot', first_name: 'Demo' }
      : method === 'getWebhookInfo' ? { url: '', pending_update_count: 0 }
      : method === 'createChatInviteLink' ? { invite_link: `https://t.me/+inv${calls.length}` }
      : true;
    return r as T;
  },
};
const sent = (m = 'sendMessage') => calls.filter((c) => c.method === m);
const lastText = () => [...calls].reverse().find((c) => c.method === 'sendMessage' || c.method === 'editMessageText')!.params;
const buttons = (p: any) => (p.reply_markup?.inline_keyboard ?? []).flat();

let app: INestApplication;
let owner: Awaited<ReturnType<typeof login>>;
let p1: string, p2: string, tg: string;
let updateId = 1;
const SECRET = 'test-webhook-secret-abcdefghij';

function post(update: Record<string, unknown>, secret: string | null = SECRET) {
  const r = request(app.getHttpServer()).post('/api/telegram/webhook');
  if (secret) r.set('X-Telegram-Bot-Api-Secret-Token', secret);
  return r.send({ update_id: updateId++, ...update });
}
const from = (id: number, extra: Record<string, unknown> = {}) => ({ id, is_bot: false, first_name: 'عميل', ...extra });
const start = (id: number) => post({ message: { message_id: 1, chat: { id, type: 'private' }, from: from(id), text: '/start' } });
const tap = (id: number, data: string) => post({ callback_query: { id: 'cq', from: from(id), data, message: { message_id: 5, chat: { id, type: 'private' } } } });

beforeAll(async () => {
  await resetDb();
  await addAdmin('owner@test.local', 'owner');
  app = await startApp();
  app.get(BotApi).setFactory(() => fakeTelegram);
  owner = await login(app, 'owner@test.local');
  const pl = (await owner.get('/api/platforms')).body;
  p1 = pl.find((p: any) => p.code === 'platform_1').id;
  p2 = pl.find((p: any) => p.code === 'platform_2').id;
  tg = (await owner.post('/api/telegram/services').send({ code: 'tg_vip', display_name: 'قروب VIP' })).body.id;
  // catalog: two plans on platform 1, one on platform 2, one Telegram plan; one platform-1 plan has no Salla product
  const mk = async (svc: string, name: string, v: number, u: string, price: number, salla: number | null) => {
    const plan = (await owner.post(`/api/services/${svc}/plans`).send({ name, duration_value: v, duration_unit: u, price })).body;
    if (salla) await owner.post('/api/products').send({ salla_product_id: salla, service_id: svc, plan_id: plan.id, salla_url: `https://store.example/p${salla}` });
    return plan.id;
  };
  await mk(p1, 'ثلاثة أشهر', 3, 'month', 250, 101);
  await mk(p1, 'بدون منتج', 1, 'month', 99, null);
  await mk(p2, 'شهر', 1, 'month', 100, 201);
  await mk(tg, 'شهر VIP', 1, 'month', 80, 301);
  await owner.post(`/api/telegram/services/${tg}/groups`).send({ chat_id: '-1001234567890', chat_type: 'supergroup', title: 'VIP' });
});
afterAll(async () => app?.close());
beforeEach(() => { calls.length = 0; });

describe('webhook security', () => {
  it('is closed until a webhook secret exists, then accepts only that secret', async () => {
    expect((await start(1)).status).toBe(503);
    await owner.put('/api/settings/integrations/telegram.bot_token').send({ value: '1234567890:AAH-abcdefghijklmnopqrstuvwxyz_0123' });
    await sqlq(`DELETE FROM integration_secrets WHERE key='telegram.webhook_secret'`);
    const { SecretsService } = await import('../src/modules/settings/secrets.service');
    const [admin] = await sqlq<{ id: string }>(`SELECT id FROM admin_users LIMIT 1`);
    await app.get(SecretsService).set('telegram.webhook_secret', SECRET, admin.id);
    expect((await post({ message: {} }, null)).status).toBe(401);
    expect((await post({ message: {} }, 'wrong-secret')).status).toBe(401);
    expect((await start(1001)).status).toBe(200);
  });
});

describe('customer flow', () => {
  it('registers on /start by Telegram id and shows the 7-item main menu', async () => {
    await start(1001);
    const [u] = await sqlq(`SELECT first_name FROM users WHERE telegram_user_id = 1001`);
    expect(u).toBeTruthy();
    const labels = buttons(lastText()).map((b: any) => b.text);
    expect(labels).toHaveLength(7);
    expect(labels.join()).toContain('اشتراكات المنصات');
    expect(labels.join()).toContain('الدعم الفني');
  });

  it('processes a repeated update only once', async () => {
    const u = { update_id: 999999, message: { message_id: 1, chat: { id: 1001, type: 'private' }, from: from(1001), text: '/start' } };
    for (let i = 0; i < 2; i++) await request(app.getHttpServer()).post('/api/telegram/webhook').set('X-Telegram-Bot-Api-Secret-Token', SECRET).send(u);
    expect(sent()).toHaveLength(1);
  });

  it('lists platforms by their current names from the database, escaped, and hides hidden ones', async () => {
    await owner.patch(`/api/platforms/${p1}`).send({ display_name: 'منصة <Majed> Pro' });
    await owner.patch(`/api/platforms/${p2}`).send({ is_visible: false });
    await tap(1001, 'pl');
    const names = buttons(lastText()).map((b: any) => b.text);
    expect(names).toContain('منصة <Majed> Pro');
    expect(names).not.toContain('المنصة التحليلية الثانية');
    await owner.patch(`/api/platforms/${p2}`).send({ is_visible: true });
  });

  it('shows only the chosen platform\'s plans that can actually be bought, with dashboard prices', async () => {
    await tap(1001, `sv:${p1}`);
    const p = lastText();
    expect(p.text).toContain('منصة &lt;Majed&gt; Pro');
    const labels = buttons(p).map((b: any) => b.text);
    expect(labels.some((l: string) => l.includes('ثلاثة أشهر') && l.includes('250'))).toBe(true);
    expect(labels.join()).not.toContain('بدون منتج'); // no Salla product
    expect(labels.join()).not.toContain('100 ريال'); // platform 2's plan
    await tap(1001, `sv:${p2}`);
    expect(buttons(lastText()).map((b: any) => b.text).join()).not.toContain('ثلاثة أشهر');
  });

  it('starts a purchase session and sends the customer to Salla with their Telegram id to paste', async () => {
    const [prod] = await sqlq<{ id: string }>(`SELECT id FROM products WHERE salla_product_id = 101`);
    await tap(1001, `by:${prod.id}`);
    const p = lastText();
    expect(p.text).toContain('<code>1001</code>');
    expect(p.text).toContain('معرّف التلجرام');
    expect(buttons(p).find((b: any) => b.url)?.url).toBe('https://store.example/p101');
    await tap(1001, `by:${prod.id}`);
    const sessions = await sqlq(`SELECT s.status FROM purchase_sessions s JOIN users u ON u.id = s.user_id WHERE u.telegram_user_id = 1001`);
    expect(sessions).toHaveLength(1); // reused, not duplicated
    expect(await sqlq(`SELECT 1 FROM subscriptions`)).toHaveLength(0); // nothing is activated from the bot
  });

  it('shows each subscription separately with days left', async () => {
    const [u] = await sqlq<{ id: string }>(`SELECT id FROM users WHERE telegram_user_id = 1001`);
    const plan = async (svc: string) => (await sqlq<{ id: string }>(`SELECT id FROM plans WHERE service_id=$1 LIMIT 1`, [svc]))[0].id;
    await sqlq(`INSERT INTO subscriptions (user_id,service_id,plan_id,status,starts_at,ends_at,plan_name_snapshot) VALUES ($1,$2,$3,'active',now(),now()+interval '10 days','ثلاثة أشهر')`, [u.id, p1, await plan(p1)]);
    await sqlq(`INSERT INTO subscriptions (user_id,service_id,plan_id,status,starts_at,ends_at,plan_name_snapshot) VALUES ($1,$2,$3,'expired',now()-interval '40 days',now()-interval '10 days','شهر')`, [u.id, p2, await plan(p2)]);
    await sqlq(`INSERT INTO subscriptions (user_id,service_id,plan_id,status,starts_at,ends_at,plan_name_snapshot) VALUES ($1,$2,$3,'active',now(),now()+interval '20 days','شهر VIP')`, [u.id, tg, await plan(tg)]);
    await tap(1001, 'my');
    const t = lastText().text;
    expect(t).toMatch(/Majed[\s\S]*نشط[\s\S]*10 يوم/);
    expect(t).toMatch(/الثانية[\s\S]*منتهٍ/);
    expect(t).toMatch(/قروب VIP[\s\S]*20 يوم/);
  });

  it('shows only the customer\'s own accounts, and delivers the temporary password once to its owner only', async () => {
    const [u] = await sqlq<{ id: string }>(`SELECT id FROM users WHERE telegram_user_id = 1001`);
    await owner.patch(`/api/platforms/${p1}`).send({ login_url: 'https://majed.example/login' });
    const r = await app.get(AccountsService).ensureAccount(u.id, p1, new Date(Date.now() + 10 * 86400_000));
    await start(2002); // another customer
    await tap(2002, `pw:${r.accountId}`);
    expect(sent().some((c) => String(c.params.text).includes('tg1001'))).toBe(false);

    await tap(1001, 'ac');
    const p = lastText();
    expect(p.text).toContain('tg1001');
    expect(buttons(p).some((b: any) => b.callback_data === `pw:${r.accountId}`)).toBe(true);
    await tap(1001, `pw:${r.accountId}`);
    const msg = sent().find((c) => String(c.params.text).includes('كلمة المرور المؤقتة'))!;
    expect(msg.params.protect_content).toBe(true);
    expect(msg.params.text).toMatch(/<tg-spoiler><code>[A-Za-z0-9]{16}<\/code><\/tg-spoiler>/);
    calls.length = 0;
    await tap(1001, `pw:${r.accountId}`);
    expect(sent()[0].params.text).toContain('لا توجد كلمة مرور مؤقتة');
  });

  it('accepts a shared phone only when it is the sender\'s own', async () => {
    await post({ message: { message_id: 2, chat: { id: 1001, type: 'private' }, from: from(1001), contact: { user_id: 5555, phone_number: '966511111111' } } });
    expect((await sqlq<{ phone_e164: string | null }>(`SELECT phone_e164 FROM users WHERE telegram_user_id=1001`))[0].phone_e164).toBeNull();
    await post({ message: { message_id: 3, chat: { id: 1001, type: 'private' }, from: from(1001), contact: { user_id: 1001, phone_number: '966511111111' } } });
    expect((await sqlq<{ phone_e164: string }>(`SELECT phone_e164 FROM users WHERE telegram_user_id=1001`))[0].phone_e164).toBe('+966511111111');
    const [ev] = await sqlq(`SELECT payload FROM webhook_events WHERE payload::text LIKE '%contact%' LIMIT 1`);
    expect(JSON.stringify(ev)).not.toContain('966511111111');
  });

  it('answers a blocked customer with a notice only', async () => {
    await sqlq(`UPDATE users SET status='blocked' WHERE telegram_user_id=2002`);
    await tap(2002, 'pl');
    expect(lastText().text).toContain('موقوف');
  });
});

describe('Telegram group access', () => {
  it('gives a subscriber a personal join-request link', async () => {
    const [g] = await sqlq<{ id: string }>(`SELECT id FROM telegram_groups LIMIT 1`);
    await tap(1001, `jl:${g.id}`);
    const create = calls.find((c) => c.method === 'createChatInviteLink')!;
    expect(create.params).toMatchObject({ chat_id: '-1001234567890', creates_join_request: true });
    expect(buttons(lastText()).find((b: any) => b.url)?.url).toMatch(/^https:\/\/t\.me\/\+inv/);
  });

  it('approves the subscriber\'s join request and declines anyone else', async () => {
    await post({ chat_join_request: { chat: { id: -1001234567890, type: 'supergroup' }, from: from(1001), date: 0 } });
    expect(calls.map((c) => c.method)).toContain('approveChatJoinRequest');
    const [m] = await sqlq<{ status: string }>(`SELECT m.status FROM telegram_memberships m JOIN users u ON u.id=m.user_id WHERE u.telegram_user_id=1001`);
    expect(m.status).toBe('member');
    calls.length = 0;
    await post({ chat_join_request: { chat: { id: -1001234567890, type: 'supergroup' }, from: from(3003), date: 0 } });
    expect(calls.map((c) => c.method)).toContain('declineChatJoinRequest');
    expect(calls.map((c) => c.method)).not.toContain('approveChatJoinRequest');
  });

  it('records whether the bot has admin rights in a registered chat', async () => {
    await post({ my_chat_member: { chat: { id: -1001234567890, type: 'supergroup', title: 'VIP Room' }, new_chat_member: { status: 'administrator', can_invite_users: true, can_restrict_members: true } } });
    const [g] = await sqlq<{ bot_rights_ok: boolean; title: string }>(`SELECT bot_rights_ok, title FROM telegram_groups`);
    expect(g).toMatchObject({ bot_rights_ok: true, title: 'VIP Room' });
  });
});

describe('bot setup from the dashboard', () => {
  it('needs the public URL, then registers the webhook with the secret', async () => {
    expect((await owner.post('/api/telegram/bot/connect')).status).toBe(400);
    await owner.put('/api/settings/app.public_url').send({ value: 'https://subs.example.com/' });
    const r = await owner.post('/api/telegram/bot/connect');
    expect(r.status).toBe(200);
    const hook = calls.find((c) => c.method === 'setWebhook')!;
    expect(hook.params).toMatchObject({ url: 'https://subs.example.com/api/telegram/webhook', secret_token: SECRET });
    expect(hook.params.allowed_updates).toContain('chat_join_request');
    expect(r.body.bot.username).toBe('demo_subs_bot');
    expect(JSON.stringify(r.body)).not.toContain('AAH-');
  });
});
