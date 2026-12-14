import { Inject, Injectable, Logger } from '@nestjs/common';
import { DB } from '../../common/tokens';
import type { Database } from '../../db/db';
import { BotApi } from './bot-api.provider';

/**
 * Who may be inside which Telegram chat. Invite links require a join request, so a forwarded link is useless:
 * the bot approves only the Telegram user who holds an active subscription to that chat's service.
 */
@Injectable()
export class AccessService {
  private readonly log = new Logger('TelegramAccess');

  constructor(@Inject(DB) private readonly db: Database, @Inject(BotApi) private readonly bot: BotApi) {}

  async activeSubscriptionFor(userId: string, serviceId: string) {
    return this.db.selectFrom('subscriptions').select(['id', 'ends_at']).where('user_id', '=', userId).where('service_id', '=', serviceId)
      .where('status', '=', 'active').where('ends_at', '>', new Date()).executeTakeFirst();
  }

  /** A personal join-request link for one chat, valid 24h. Reuses an unexpired one. */
  async inviteLink(userId: string, groupId: string) {
    const g = await this.db.selectFrom('telegram_groups').selectAll().where('id', '=', groupId).where('is_active', '=', true).where('archived_at', 'is', null).executeTakeFirst();
    if (!g) return null;
    const sub = await this.activeSubscriptionFor(userId, g.service_id);
    if (!sub) return null;
    const existing = await this.db.selectFrom('invitation_links').select('invite_link').where('user_id', '=', userId).where('telegram_group_id', '=', groupId)
      .where('revoked_at', 'is', null).where('expires_at', '>', new Date(Date.now() + 3600_000)).executeTakeFirst();
    if (existing) return existing.invite_link;
    const api = await this.bot.get();
    const expires = new Date(Date.now() + 86400_000);
    const link = await api.call<{ invite_link: string }>('createChatInviteLink', {
      chat_id: g.chat_id, name: `sub-${sub.id.slice(0, 8)}`, creates_join_request: true, expire_date: Math.floor(expires.getTime() / 1000),
    });
    await this.db.insertInto('invitation_links').values({
      telegram_group_id: groupId, user_id: userId, subscription_id: sub.id, invite_link: link.invite_link, creates_join_request: true, expires_at: expires,
    }).execute();
    await this.db.insertInto('telegram_memberships').values({ user_id: userId, telegram_group_id: groupId, subscription_id: sub.id, status: 'invited' })
      .onConflict((oc) => oc.columns(['user_id', 'telegram_group_id']).doUpdateSet({ subscription_id: sub.id, updated_at: new Date() })).execute();
    return link.invite_link;
  }

  /** chat_join_request: approve the subscriber, decline anyone else. */
  async onJoinRequest(chatId: string, telegramUserId: string) {
    const api = await this.bot.get();
    const g = await this.db.selectFrom('telegram_groups').select(['id', 'service_id', 'title']).where('chat_id', '=', chatId).where('archived_at', 'is', null).executeTakeFirst();
    const user = await this.db.selectFrom('users').select(['id', 'status']).where('telegram_user_id', '=', telegramUserId).executeTakeFirst();
    const sub = g && user && user.status === 'active' ? await this.activeSubscriptionFor(user.id, g.service_id) : undefined;
    if (!g || !user || !sub) {
      await api.call('declineChatJoinRequest', { chat_id: chatId, user_id: telegramUserId });
      await api.call('sendMessage', { chat_id: telegramUserId, text: 'لا يوجد لديك اشتراك نشط في هذه الخدمة. يمكنك الاشتراك من القائمة الرئيسية: /start' }).catch(() => {});
      return 'declined' as const;
    }
    await api.call('approveChatJoinRequest', { chat_id: chatId, user_id: telegramUserId });
    await this.db.insertInto('telegram_memberships').values({ user_id: user.id, telegram_group_id: g.id, subscription_id: sub.id, status: 'member', joined_at: new Date() })
      .onConflict((oc) => oc.columns(['user_id', 'telegram_group_id']).doUpdateSet({ subscription_id: sub.id, status: 'member', joined_at: new Date(), removed_at: null, updated_at: new Date() })).execute();
    await this.db.updateTable('invitation_links').set({ used_at: new Date() }).where('user_id', '=', user.id).where('telegram_group_id', '=', g.id).where('used_at', 'is', null).execute();
    return 'approved' as const;
  }

  /** chat_member: someone joined or left. Unknown joiners without a subscription are removed. */
  async onMemberUpdate(chatId: string, telegramUserId: string, newStatus: string) {
    const g = await this.db.selectFrom('telegram_groups').select(['id', 'service_id']).where('chat_id', '=', chatId).executeTakeFirst();
    if (!g) return;
    const user = await this.db.selectFrom('users').select('id').where('telegram_user_id', '=', telegramUserId).executeTakeFirst();
    if (newStatus === 'left' || newStatus === 'kicked') {
      if (user) await this.db.updateTable('telegram_memberships').set({ status: newStatus === 'left' ? 'left' : 'removed', removed_at: new Date(), updated_at: new Date() })
        .where('user_id', '=', user.id).where('telegram_group_id', '=', g.id).execute();
      return;
    }
    if (newStatus !== 'member') return;
    const sub = user ? await this.activeSubscriptionFor(user.id, g.service_id) : undefined;
    if (!sub) {
      // Joined without a subscription (e.g. added by someone): remove without a permanent ban.
      const api = await this.bot.get();
      await api.call('banChatMember', { chat_id: chatId, user_id: telegramUserId, until_date: Math.floor(Date.now() / 1000) + 60 });
      await api.call('unbanChatMember', { chat_id: chatId, user_id: telegramUserId, only_if_banned: true });
      this.log.warn(`removed ${telegramUserId} from ${chatId}: no active subscription`);
    }
  }

  /** my_chat_member: records whether the bot has the rights it needs in a registered chat. */
  async onBotStatus(chatId: string, status: string, rights: { can_invite_users?: boolean; can_restrict_members?: boolean }, title?: string) {
    const isAdmin = status === 'administrator';
    await this.db.updateTable('telegram_groups').set({
      bot_is_admin: isAdmin, bot_rights_ok: isAdmin && !!rights.can_invite_users && !!rights.can_restrict_members, ...(title ? { title } : {}), updated_at: new Date(),
    }).where('chat_id', '=', chatId).execute();
  }
}
