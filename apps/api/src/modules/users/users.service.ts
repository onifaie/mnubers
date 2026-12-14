import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DB } from '../../common/tokens';
import type { Database } from '../../db/db';

/** The fields Telegram sends about a user in every update ("from"). */
export interface TelegramFrom {
  id: number | string;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
  last_name?: string;
  language_code?: string;
}

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Database) {}

  /**
   * Registers or refreshes a customer from a Telegram update. The Telegram user id is the identity;
   * username and names are refreshed each time because people change them.
   */
  async upsertFromTelegram(from: TelegramFrom) {
    if (from.is_bot) throw new Error('Bots cannot register');
    const id = String(from.id);
    if (!/^\d{1,20}$/.test(id)) throw new Error('Invalid Telegram user id');
    return this.db.insertInto('users')
      .values({
        telegram_user_id: id,
        telegram_username: from.username ?? null,
        first_name: from.first_name ?? null,
        last_name: from.last_name ?? null,
        language_code: from.language_code ?? null,
        last_seen_at: new Date(),
      })
      .onConflict((oc) => oc.column('telegram_user_id').doUpdateSet((eb) => ({
        telegram_username: eb.ref('excluded.telegram_username'),
        first_name: eb.ref('excluded.first_name'),
        last_name: eb.ref('excluded.last_name'),
        language_code: eb.ref('excluded.language_code'),
        last_seen_at: new Date(),
        bot_blocked_at: null,
        updated_at: new Date(),
      })))
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** Phone shared through Telegram's "share contact" button; only accepted when it is the sender's own contact. */
  async setVerifiedPhone(telegramUserId: string, contactUserId: string | number | undefined, phone: string) {
    if (String(contactUserId) !== telegramUserId) return false;
    const e164 = '+' + phone.replace(/\D/g, '');
    await this.db.updateTable('users').set({ phone_e164: e164, phone_verified_at: new Date(), updated_at: new Date() })
      .where('telegram_user_id', '=', telegramUserId).execute();
    return true;
  }

  async findByTelegramId(telegramUserId: string) {
    return this.db.selectFrom('users').selectAll().where('telegram_user_id', '=', telegramUserId).executeTakeFirst();
  }

  /** Admin search: name, @username, Telegram id, email, phone, or a Salla order number. */
  async search(q: string, limit: number, offset: number) {
    const term = q.trim().replace(/^@/, '');
    let query = this.db.selectFrom('users as u')
      .select((eb) => [
        'u.id', 'u.telegram_user_id', 'u.telegram_username', 'u.first_name', 'u.last_name', 'u.email', 'u.phone_e164', 'u.status', 'u.registered_at', 'u.last_seen_at',
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('user_id', '=', 'u.id').where('status', '=', 'active').as('active_subscriptions'),
      ]);
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      query = query.where((eb) => {
        const ors = [
          eb('u.telegram_username', 'ilike', like),
          eb(sql`coalesce(u.first_name,'') || ' ' || coalesce(u.last_name,'')`, 'ilike', like),
          eb('u.email', 'ilike', like),
          eb('u.phone_e164', 'like', like),
          eb.exists(eb.selectFrom('salla_orders as o').select('o.id').whereRef('o.user_id', '=', 'u.id').where('o.reference_id', '=', term)),
        ];
        if (/^\d{1,20}$/.test(term)) {
          ors.push(eb('u.telegram_user_id', '=', term));
          ors.push(eb.exists(eb.selectFrom('salla_orders as o').select('o.id').whereRef('o.user_id', '=', 'u.id').where('o.salla_order_id', '=', term)));
        }
        return eb.or(ors);
      });
    }
    const [rows, total] = await Promise.all([
      query.orderBy('u.registered_at', 'desc').limit(limit).offset(offset).execute(),
      query.clearSelect().select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow(),
    ]);
    return { rows, total: total.n };
  }

  /** Everything about one customer, each service listed separately. */
  async profile(id: string) {
    const user = await this.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    if (!user) return null;
    const [subscriptions, accounts, orders, memberships] = await Promise.all([
      this.db.selectFrom('subscriptions as s').innerJoin('services as v', 'v.id', 's.service_id')
        .select(['s.id', 's.service_id', 'v.display_name as service_name', 'v.type as service_type', 's.plan_name_snapshot', 's.status', 's.starts_at', 's.ends_at', 's.suspended_at', 's.frozen_remaining',
          sql<number | null>`case when s.status = 'active' then greatest(0, ceil(extract(epoch from (s.ends_at - now())) / 86400))::int end`.as('remaining_days')])
        .where('s.user_id', '=', id).orderBy('v.sort_order').orderBy('s.created_at', 'desc').execute(),
      this.db.selectFrom('platform_accounts as a').innerJoin('services as v', 'v.id', 'a.service_id')
        .select(['a.id', 'a.service_id', 'v.display_name as service_name', 'a.username', 'a.status', 'a.access_until', 'a.must_change_password', 'a.last_error', 'a.created_at'])
        .where('a.user_id', '=', id).execute(),
      this.db.selectFrom('salla_orders').select(['id', 'salla_order_id', 'reference_id', 'grand_total', 'currency', 'processing', 'created_at'])
        .where('user_id', '=', id).orderBy('created_at', 'desc').limit(50).execute(),
      this.db.selectFrom('telegram_memberships as m').innerJoin('telegram_groups as g', 'g.id', 'm.telegram_group_id')
        .select(['m.id', 'g.title', 'g.chat_type', 'm.status', 'm.joined_at', 'm.removed_at']).where('m.user_id', '=', id).execute(),
    ]);
    return { user, subscriptions, accounts, orders, memberships };
  }
}
