import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { DB } from '../../common/tokens';
import type { Database } from '../../db/db';
import { AccountsService } from '../accounts/accounts.service';
import { UsersService, type TelegramFrom } from '../users/users.service';
import { AccessService } from './access.service';
import { BotApi } from './bot-api.provider';
import { h, type InlineKeyboard, type TelegramApi } from './telegram.client';
import { ACC, MENU, STATUS, day, daysLeft, duration, money } from './text';

type User = Awaited<ReturnType<UsersService['upsertFromTelegram']>>;
interface Screen { text: string; keyboard: InlineKeyboard }
const back: InlineKeyboard = [[{ text: MENU.back, callback_data: 'm' }]];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * The customer bot. Every screen is rebuilt from the database on each tap, so platform names,
 * plans, prices and durations always match the dashboard. Every lookup is scoped to the sender.
 */
@Injectable()
export class BotService {
  private readonly log = new Logger('Bot');

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(BotApi) private readonly bot: BotApi,
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  /** Entry point for one Telegram update. Duplicate update_ids are ignored. */
  async handle(update: Record<string, any>) {
    const fresh = await this.db.insertInto('webhook_events')
      .values({ source: 'telegram', event: Object.keys(update).find((k) => k !== 'update_id') ?? 'unknown', dedupe_key: String(update.update_id), signature_valid: true, payload: JSON.stringify(redactUpdate(update)) })
      .onConflict((oc) => oc.columns(['source', 'dedupe_key']).doNothing()).returning('id').executeTakeFirst();
    if (!fresh) return;
    try {
      const api = await this.bot.get();
      if (update.message) await this.onMessage(api, update.message);
      else if (update.callback_query) await this.onCallback(api, update.callback_query);
      else if (update.chat_join_request) await this.access.onJoinRequest(String(update.chat_join_request.chat.id), String(update.chat_join_request.from.id));
      else if (update.chat_member) await this.access.onMemberUpdate(String(update.chat_member.chat.id), String(update.chat_member.new_chat_member.user.id), update.chat_member.new_chat_member.status);
      else if (update.my_chat_member) await this.access.onBotStatus(String(update.my_chat_member.chat.id), update.my_chat_member.new_chat_member.status, update.my_chat_member.new_chat_member, update.my_chat_member.chat.title);
      await this.db.updateTable('webhook_events').set({ status: 'processed', processed_at: new Date() }).where('id', '=', fresh.id).execute();
    } catch (e) {
      this.log.error(`update ${update.update_id}: ${(e as Error).message}`);
      await this.db.updateTable('webhook_events').set({ status: 'failed', error: (e as Error).message.slice(0, 500), attempts: sql`attempts + 1` }).where('id', '=', fresh.id).execute();
    }
  }

  // ---------- messages ----------

  private async onMessage(api: TelegramApi, msg: Record<string, any>) {
    if (msg.chat?.type !== 'private' || !msg.from || msg.from.is_bot) return;
    const user = await this.users.upsertFromTelegram(msg.from as TelegramFrom);
    if (user.status === 'blocked') return this.send(api, msg.chat.id, { text: 'حسابك موقوف. للاستفسار تواصل مع الدعم الفني.', keyboard: [] });
    if (msg.contact) {
      const ok = await this.users.setVerifiedPhone(user.telegram_user_id, msg.contact.user_id, msg.contact.phone_number);
      await api.call('sendMessage', { chat_id: msg.chat.id, text: ok ? 'تم توثيق رقم جوالك ✅' : 'أرسل رقمك أنت عبر زر «مشاركة رقمي».', reply_markup: { remove_keyboard: true } });
      return this.send(api, msg.chat.id, await this.mainMenu(user));
    }
    // /start, any text: show the main menu.
    return this.send(api, msg.chat.id, await this.mainMenu(user));
  }

  // ---------- buttons ----------

  private async onCallback(api: TelegramApi, cq: Record<string, any>) {
    const chatId = cq.message?.chat?.id;
    const user = await this.users.upsertFromTelegram(cq.from as TelegramFrom);
    await api.call('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
    if (!chatId) return;
    if (user.status === 'blocked') return this.send(api, chatId, { text: 'حسابك موقوف. للاستفسار تواصل مع الدعم الفني.', keyboard: [] });
    const [cmd, arg] = String(cq.data ?? '').split(':');
    if (cmd === 'phone') {
      return api.call('sendMessage', {
        chat_id: chatId, text: 'اضغط الزر بالأسفل لمشاركة رقم جوالك المسجّل في Telegram:',
        reply_markup: { keyboard: [[{ text: '📱 مشاركة رقمي', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
      });
    }
    if (cmd === 'pw') return this.sendPassword(api, chatId, user, arg);
    const screen = await this.route(user, cmd, arg);
    // Edit the menu in place; fall back to a new message if the old one can't be edited.
    try {
      await api.call('editMessageText', { chat_id: chatId, message_id: cq.message.message_id, text: screen.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: screen.keyboard } });
    } catch {
      await this.send(api, chatId, screen);
    }
  }

  private async route(user: User, cmd: string, arg?: string): Promise<Screen> {
    switch (cmd) {
      case 'pl': return this.servicesScreen('analytical_platform', MENU.platforms);
      case 'tg': return this.servicesScreen('telegram', MENU.telegram);
      case 'sv': return this.plansScreen(arg!);
      case 'pn': return this.planScreen(arg!);
      case 'bd': return this.bundlesScreen();
      case 'bb': return this.bundleScreen(arg!);
      case 'by': return this.buy(user, arg!);
      case 'my': return this.myServices(user);
      case 'ac': return this.myAccounts(user);
      case 'jl': return this.joinLink(user, arg!);
      case 'rn': return this.renewScreen(user);
      case 'sp': return this.supportScreen();
      default: return this.mainMenu(user);
    }
  }

  // ---------- screens ----------

  async mainMenu(user: User): Promise<Screen> {
    const name = h(user.first_name ?? 'بك');
    return {
      text: `مرحباً ${name} 👋\nاختر من القائمة:`,
      keyboard: [
        [{ text: MENU.platforms, callback_data: 'pl' }],
        [{ text: MENU.telegram, callback_data: 'tg' }],
        [{ text: MENU.bundles, callback_data: 'bd' }],
        [{ text: MENU.mine, callback_data: 'my' }, { text: MENU.accounts, callback_data: 'ac' }],
        [{ text: MENU.renew, callback_data: 'rn' }, { text: MENU.support, callback_data: 'sp' }],
      ],
    };
  }

  /** Lists the visible services of one type with their current display names. */
  private async servicesScreen(type: 'analytical_platform' | 'telegram', title: string): Promise<Screen> {
    let q = this.db.selectFrom('services as s').select(['s.id', 's.display_name', 's.description'])
      .where('s.type', '=', type).where('s.is_visible', '=', true).where('s.archived_at', 'is', null);
    if (type === 'analytical_platform') q = q.innerJoin('analytical_platforms as p', 'p.service_id', 's.id').where('p.is_enabled', '=', true);
    const rows = await q.orderBy('s.sort_order').execute();
    if (!rows.length) return { text: `${title}\n\nلا توجد خدمات متاحة حالياً.`, keyboard: back };
    return {
      text: `<b>${title}</b>\nاختر الخدمة:`,
      keyboard: [...rows.map((r) => [{ text: r.display_name, callback_data: `sv:${r.id}` }]), ...back],
    };
  }

  /** Plans of exactly one service. */
  private async plansScreen(serviceId: string): Promise<Screen> {
    if (!isUuid(serviceId)) return { text: 'غير متاح.', keyboard: back };
    const svc = await this.db.selectFrom('services').select(['id', 'display_name', 'description', 'type', 'is_visible', 'archived_at']).where('id', '=', serviceId).executeTakeFirst();
    if (!svc || !svc.is_visible || svc.archived_at) return { text: 'هذه الخدمة غير متاحة حالياً.', keyboard: back };
    const plans = await this.sellablePlans().where('p.service_id', '=', serviceId).execute();
    const parent = svc.type === 'telegram' ? 'tg' : 'pl';
    const header = `<b>${h(svc.display_name)}</b>${svc.description ? `\n${h(svc.description)}` : ''}`;
    if (!plans.length) return { text: `${header}\n\nلا توجد باقات متاحة حالياً.`, keyboard: [[{ text: '« رجوع', callback_data: parent }], ...back] };
    return {
      text: `${header}\n\nاختر الباقة:`,
      keyboard: [
        ...plans.map((p) => [{ text: `${p.name} · ${duration(p.duration_value, p.duration_unit)} · ${money(p.price, p.currency)}`, callback_data: `pn:${p.id}` }]),
        [{ text: '« رجوع', callback_data: parent }],
        ...back,
      ],
    };
  }

  private async planScreen(planId: string): Promise<Screen> {
    if (!isUuid(planId)) return { text: 'غير متاح.', keyboard: back };
    const p = await this.sellablePlans().where('p.id', '=', planId).executeTakeFirst();
    if (!p) return { text: 'هذه الباقة غير متاحة حالياً.', keyboard: back };
    const lines = [
      `<b>${h(p.service_name)}</b>`,
      `الباقة: ${h(p.name)}`,
      `المدة: ${duration(p.duration_value, p.duration_unit)}`,
      `السعر: ${money(p.price, p.currency)}`,
      p.description ? `\n${h(p.description)}` : '',
      '\nإذا كان لديك اشتراك نشط في هذه الخدمة تُضاف المدة إلى تاريخ انتهائه الحالي.',
    ];
    return {
      text: lines.filter(Boolean).join('\n'),
      keyboard: [[{ text: '🛒 اشترك الآن', callback_data: `by:${p.product_id}` }], [{ text: '« رجوع', callback_data: `sv:${p.service_id}` }], ...back],
    };
  }

  private async bundlesScreen(): Promise<Screen> {
    const rows = await this.db.selectFrom('bundle_products as b').innerJoin('products as pr', 'pr.id', 'b.product_id')
      .select(['b.id', 'b.name', 'pr.expected_price', 'pr.currency'])
      .where('b.is_active', '=', true).where('b.archived_at', 'is', null).where('pr.is_active', '=', true).where('pr.archived_at', 'is', null).where('pr.salla_url', 'is not', null)
      .orderBy('b.sort_order').execute();
    if (!rows.length) return { text: `<b>${MENU.bundles}</b>\n\nلا توجد باقات شاملة حالياً.`, keyboard: back };
    return { text: `<b>${MENU.bundles}</b>\nاختر الباقة:`, keyboard: [...rows.map((b) => [{ text: `${b.name} · ${money(b.expected_price, b.currency)}`, callback_data: `bb:${b.id}` }]), ...back] };
  }

  private async bundleScreen(bundleId: string): Promise<Screen> {
    if (!isUuid(bundleId)) return { text: 'غير متاح.', keyboard: back };
    const b = await this.db.selectFrom('bundle_products as b').innerJoin('products as pr', 'pr.id', 'b.product_id')
      .select(['b.id', 'b.name', 'b.description', 'pr.id as product_id', 'pr.expected_price', 'pr.currency'])
      .where('b.id', '=', bundleId).where('b.is_active', '=', true).where('b.archived_at', 'is', null).executeTakeFirst();
    if (!b) return { text: 'هذه الباقة غير متاحة حالياً.', keyboard: back };
    const items = await this.db.selectFrom('bundle_items as i').innerJoin('services as s', 's.id', 'i.service_id').innerJoin('plans as p', 'p.id', 'i.plan_id')
      .select(['s.display_name', 'p.duration_value', 'p.duration_unit', 'i.override_duration_value', 'i.override_duration_unit']).where('i.bundle_id', '=', bundleId).orderBy('s.sort_order').execute();
    const list = items.map((i) => `• ${h(i.display_name)}: ${duration(i.override_duration_value ?? i.duration_value, i.override_duration_unit ?? i.duration_unit)}`).join('\n');
    return {
      text: `<b>${h(b.name)}</b>\n${b.description ? h(b.description) + '\n' : ''}\nتشمل:\n${list}\n\nالسعر: ${money(b.expected_price, b.currency)}\nكل خدمة لها اشتراكها المستقل وتاريخ انتهائها.`,
      keyboard: [[{ text: '🛒 اشترك الآن', callback_data: `by:${b.product_id}` }], [{ text: '« رجوع', callback_data: 'bd' }], ...back],
    };
  }

  /**
   * Starts a purchase session and sends the customer to the Salla product. The store's required
   * "Telegram ID" field is how the order comes back to this customer; activation happens only after
   * the signed Salla webhook is verified (phases 6–7), never from this screen.
   */
  async buy(user: User, productId: string): Promise<Screen> {
    if (!isUuid(productId)) return { text: 'غير متاح.', keyboard: back };
    const product = await this.db.selectFrom('products as pr')
      .leftJoin('product_service_mappings as m', 'm.product_id', 'pr.id')
      .leftJoin('bundle_products as b', 'b.product_id', 'pr.id')
      .select(['pr.id', 'pr.salla_url', 'pr.kind', 'm.service_id', 'm.plan_id', 'b.id as bundle_id'])
      .where('pr.id', '=', productId).where('pr.is_active', '=', true).where('pr.archived_at', 'is', null).executeTakeFirst();
    if (!product?.salla_url) return { text: 'هذه الباقة غير متاحة للشراء حالياً. تواصل مع الدعم الفني.', keyboard: back };

    const ttl = Number((await this.setting('purchase.session_ttl_minutes')) ?? 120);
    let session = await this.db.selectFrom('purchase_sessions').select(['id', 'purchase_code', 'expires_at'])
      .where('user_id', '=', user.id).where('product_id', '=', product.id).where('status', 'in', ['created', 'redirected']).where('expires_at', '>', new Date(Date.now() + 10 * 60_000))
      .executeTakeFirst();
    if (!session) {
      const token = randomBytes(32);
      session = await this.db.insertInto('purchase_sessions').values({
        user_id: user.id, product_id: product.id, service_id: product.service_id, plan_id: product.plan_id, bundle_id: product.bundle_id,
        purchase_code: Array.from(randomBytes(10), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join(''),
        token_hash: createHash('sha256').update(token).digest(), status: 'redirected', expires_at: new Date(Date.now() + ttl * 60_000),
      }).returning(['id', 'purchase_code', 'expires_at']).executeTakeFirstOrThrow();
    }
    return {
      text: [
        '<b>خطوات إتمام الشراء</b>',
        '',
        '1️⃣ انسخ رقمك في Telegram (اضغط عليه):',
        `<code>${h(user.telegram_user_id)}</code>`,
        '',
        '2️⃣ اضغط «ادفع في سلة»، والصق الرقم في حقل <b>معرّف التلجرام</b> قبل إتمام الطلب.',
        '',
        '3️⃣ بعد تأكيد الدفع يصلك التفعيل هنا تلقائياً.',
        '',
        '⚠️ تأكد أن الرقم مطابق تماماً، فهو الذي يربط الطلب بحسابك.',
      ].join('\n'),
      keyboard: [[{ text: '💳 ادفع في سلة', url: product.salla_url }], ...back],
    };
  }

  private async myServices(user: User): Promise<Screen> {
    const subs = await this.db.selectFrom('subscriptions as s').innerJoin('services as v', 'v.id', 's.service_id')
      .select(['s.id', 's.status', 's.ends_at', 's.frozen_remaining', 's.plan_name_snapshot', 'v.id as service_id', 'v.display_name', 'v.type'])
      .where('s.user_id', '=', user.id).where('s.status', 'in', ['active', 'suspended', 'pending', 'expired'])
      .orderBy('v.sort_order').execute();
    if (!subs.length) return { text: `<b>${MENU.mine}</b>\n\nلا توجد لديك اشتراكات بعد.`, keyboard: [[{ text: MENU.platforms, callback_data: 'pl' }], ...back] };
    // Latest row per service only (expired history is kept in the database, not shown here).
    const latest = [...new Map(subs.map((s) => [s.service_id, s])).values()];
    const blocks = latest.map((s) => {
      const left = s.status === 'active' ? daysLeft(s.ends_at) : null;
      return [
        `<b>${h(s.display_name)}</b>`,
        `الباقة: ${h(s.plan_name_snapshot)}`,
        `الحالة: ${STATUS[s.status]}`,
        s.status === 'active' ? `ينتهي: ${day(s.ends_at)} (${left} يوم متبقٍ)` : s.status === 'expired' ? `انتهى: ${day(s.ends_at)}` : '',
      ].filter(Boolean).join('\n');
    });
    return { text: `<b>${MENU.mine}</b>\n\n${blocks.join('\n\n')}`, keyboard: [[{ text: MENU.accounts, callback_data: 'ac' }, { text: MENU.renew, callback_data: 'rn' }], ...back] };
  }

  /** Only this customer's own accounts and chats. */
  private async myAccounts(user: User): Promise<Screen> {
    const [accounts, chats] = await Promise.all([
      this.db.selectFrom('platform_accounts as a').innerJoin('services as v', 'v.id', 'a.service_id').innerJoin('analytical_platforms as p', 'p.service_id', 'a.service_id')
        .leftJoin('subscriptions as s', (j) => j.onRef('s.user_id', '=', 'a.user_id').onRef('s.service_id', '=', 'a.service_id').on('s.status', 'in', ['active', 'suspended']))
        .select(['a.id', 'a.username', 'a.status', 'v.display_name', 'p.login_url', 's.status as sub_status', 's.ends_at',
          (eb) => eb.exists(eb.selectFrom('platform_account_credentials as c').select('c.id').whereRef('c.account_id', '=', 'a.id').where('c.purged_at', 'is', null).where('c.delivered_at', 'is', null).where('c.expires_at', '>', new Date())).as('has_password')])
        .where('a.user_id', '=', user.id).orderBy('v.sort_order').execute(),
      this.db.selectFrom('subscriptions as s').innerJoin('telegram_groups as g', 'g.service_id', 's.service_id').innerJoin('services as v', 'v.id', 's.service_id')
        .select(['g.id', 'g.title', 'g.chat_type', 'v.display_name', 's.ends_at'])
        .where('s.user_id', '=', user.id).where('s.status', '=', 'active').where('s.ends_at', '>', new Date()).where('g.is_active', '=', true).where('g.archived_at', 'is', null).execute(),
    ]);
    if (!accounts.length && !chats.length) {
      return { text: `<b>${MENU.accounts}</b>\n\nلا توجد لديك حسابات أو قروبات بعد.`, keyboard: [[{ text: '📱 توثيق رقم الجوال', callback_data: 'phone' }], ...back] };
    }
    const kb: InlineKeyboard = [];
    const blocks = accounts.map((a) => {
      if (a.login_url && a.status === 'active') kb.push([{ text: `🔗 الدخول إلى ${a.display_name}`, url: a.login_url }]);
      if (a.has_password) kb.push([{ text: `🔑 كلمة المرور المؤقتة لـ ${a.display_name}`, callback_data: `pw:${a.id}` }]);
      return [
        `<b>${h(a.display_name)}</b>`,
        `اسم المستخدم: <code>${h(a.username)}</code>`,
        a.login_url ? `رابط الدخول: ${h(a.login_url)}` : '',
        `حالة الحساب: ${ACC[a.status]}`,
        a.sub_status === 'active' ? `ينتهي الاشتراك: ${day(a.ends_at)} (${daysLeft(a.ends_at)} يوم متبقٍ)` : a.sub_status === 'suspended' ? 'الاشتراك موقوف مؤقتاً' : 'لا يوجد اشتراك نشط',
      ].filter(Boolean).join('\n');
    });
    for (const c of chats) {
      blocks.push(`<b>${h(c.title ?? c.display_name)}</b> (${c.chat_type === 'channel' ? 'قناة' : 'قروب'})\nينتهي: ${day(c.ends_at)} (${daysLeft(c.ends_at)} يوم متبقٍ)`);
      kb.push([{ text: `➕ رابط الانضمام إلى ${c.title ?? c.display_name}`, callback_data: `jl:${c.id}` }]);
    }
    return { text: `<b>${MENU.accounts}</b>\n\n${blocks.join('\n\n')}`, keyboard: [...kb, [{ text: '📱 توثيق رقم الجوال', callback_data: 'phone' }], ...back] };
  }

  private async joinLink(user: User, groupId: string): Promise<Screen> {
    if (!isUuid(groupId)) return { text: 'غير متاح.', keyboard: back };
    const link = await this.access.inviteLink(user.id, groupId);
    if (!link) return { text: 'لا يوجد لديك اشتراك نشط في هذه الخدمة.', keyboard: [[{ text: MENU.renew, callback_data: 'rn' }], ...back] };
    return {
      text: 'رابط الانضمام الخاص بك صالح لمدة 24 ساعة. اضغط الزر وأرسل طلب الانضمام، وسيُقبل تلقائياً.\n\nالرابط شخصي: لن يُقبل أي شخص آخر يستخدمه.',
      keyboard: [[{ text: '➕ انضم الآن', url: link }], [{ text: '« رجوع', callback_data: 'ac' }], ...back],
    };
  }

  private async renewScreen(user: User): Promise<Screen> {
    const subs = await this.db.selectFrom('subscriptions as s').innerJoin('services as v', 'v.id', 's.service_id')
      .select(['v.id', 'v.display_name', 's.status', 's.ends_at'])
      .where('s.user_id', '=', user.id).where('s.status', 'in', ['active', 'expired', 'suspended'])
      .where('v.is_visible', '=', true).where('v.archived_at', 'is', null).orderBy('v.sort_order').execute();
    const latest = [...new Map(subs.map((s) => [s.id, s])).values()];
    if (!latest.length) return { text: `<b>${MENU.renew}</b>\n\nلا توجد لديك اشتراكات للتجديد. اختر خدمة جديدة:`, keyboard: [[{ text: MENU.platforms, callback_data: 'pl' }], [{ text: MENU.telegram, callback_data: 'tg' }], ...back] };
    return {
      text: `<b>${MENU.renew}</b>\nاختر الاشتراك الذي تريد تجديده. يُجدَّد كل اشتراك وحده دون التأثير على غيره.`,
      keyboard: [...latest.map((s) => [{ text: `${s.display_name} · ${s.status === 'active' ? `${daysLeft(s.ends_at)} يوم متبقٍ` : STATUS[s.status]}`, callback_data: `sv:${s.id}` }]), ...back],
    };
  }

  private async supportScreen(): Promise<Screen> {
    const contact = (await this.setting('support.contact')) as string | null;
    return { text: `<b>${MENU.support}</b>\n\n${h(contact ?? 'تواصل معنا عبر المتجر.')}`, keyboard: back };
  }

  /** Sends the temporary password once, only to the account's owner, and marks it delivered. */
  private async sendPassword(api: TelegramApi, chatId: number, user: User, accountId: string | undefined) {
    if (!accountId || !isUuid(accountId)) return;
    const acc = await this.db.selectFrom('platform_accounts as a').innerJoin('services as v', 'v.id', 'a.service_id')
      .select(['a.id', 'a.user_id', 'a.username', 'v.display_name']).where('a.id', '=', accountId).executeTakeFirst();
    if (!acc || acc.user_id !== user.id) return; // never another customer's account
    const cred = await this.db.selectFrom('platform_account_credentials').select('id').where('account_id', '=', acc.id).where('purged_at', 'is', null)
      .where('delivered_at', 'is', null).where('expires_at', '>', new Date()).orderBy('created_at', 'desc').executeTakeFirst();
    const revealed = cred ? await this.accounts.revealCredential(acc.id) : null;
    if (!cred || !revealed) {
      await api.call('sendMessage', { chat_id: chatId, text: 'لا توجد كلمة مرور مؤقتة متاحة. إذا نسيت كلمة المرور تواصل مع الدعم الفني.' });
      return;
    }
    await api.call('sendMessage', {
      chat_id: chatId, parse_mode: 'HTML', protect_content: true,
      text: `<b>${h(acc.display_name)}</b>\nاسم المستخدم: <code>${h(acc.username)}</code>\nكلمة المرور المؤقتة: <tg-spoiler><code>${h(revealed.password)}</code></tg-spoiler>\n\nستُطلب منك كلمة مرور جديدة عند أول دخول. احذف هذه الرسالة بعد الدخول.`,
    });
    await this.accounts.markDelivered(cred.id);
  }

  // ---------- helpers ----------

  private sellablePlans() {
    return this.db.selectFrom('plans as p')
      .innerJoin('services as s', 's.id', 'p.service_id')
      .innerJoin('product_service_mappings as m', 'm.plan_id', 'p.id')
      .innerJoin('products as pr', 'pr.id', 'm.product_id')
      .leftJoin('analytical_platforms as ap', 'ap.service_id', 's.id')
      .select(['p.id', 'p.name', 'p.description', 'p.duration_value', 'p.duration_unit', 'p.price', 'p.currency', 'p.service_id', 's.display_name as service_name', 'pr.id as product_id'])
      .where('p.is_active', '=', true).where('p.archived_at', 'is', null)
      .where('s.is_visible', '=', true).where('s.archived_at', 'is', null)
      .where('pr.is_active', '=', true).where('pr.archived_at', 'is', null).where('pr.salla_url', 'is not', null)
      .where((eb) => eb.or([eb('ap.service_id', 'is', null), eb('ap.is_enabled', '=', true)]))
      .distinctOn(['p.sort_order', 'p.id'])
      .orderBy('p.sort_order').orderBy('p.id');
  }

  private async setting(key: string) {
    return (await this.db.selectFrom('system_settings').select('value').where('key', '=', key).executeTakeFirst())?.value ?? null;
  }

  private async send(api: TelegramApi, chatId: number | string, s: Screen) {
    await api.call('sendMessage', { chat_id: chatId, text: s.text, parse_mode: 'HTML', disable_web_page_preview: true, ...(s.keyboard.length ? { reply_markup: { inline_keyboard: s.keyboard } } : {}) });
  }
}

const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

/** Phone numbers are kept on the user row; not in the raw event log. */
function redactUpdate(u: Record<string, any>) {
  if (u.message?.contact) return { ...u, message: { ...u.message, contact: { user_id: u.message.contact.user_id, phone_number: '[redacted]' } } };
  return u;
}
