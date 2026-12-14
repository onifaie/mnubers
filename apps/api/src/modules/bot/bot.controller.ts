import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { AdminPrincipal, CurrentAdmin, Public, Requires } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import type { Database } from '../../db/db';
import { SecretsService } from '../settings/secrets.service';
import { BotApi } from './bot-api.provider';
import { BotService } from './bot.service';
import { TelegramApiError } from './telegram.client';

const ALLOWED_UPDATES = ['message', 'callback_query', 'chat_join_request', 'chat_member', 'my_chat_member'];

@Controller('telegram')
export class BotController {
  constructor(
    @Inject(BotService) private readonly botService: BotService,
    @Inject(BotApi) private readonly bot: BotApi,
    @Inject(SecretsService) private readonly secrets: SecretsService,
    @Inject(DB) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Telegram → us. Accepted only with the secret token we registered with setWebhook. */
  @Public()
  @Post('webhook')
  @HttpCode(200)
  async webhook(@Headers('x-telegram-bot-api-secret-token') given: string | undefined, @Body() update: Record<string, unknown>) {
    const secret = await this.secrets.get('telegram.webhook_secret');
    if (!secret) throw new ServiceUnavailableException('bot not configured');
    if (!given || !safeEqual(given, secret)) throw new UnauthorizedException();
    if (typeof update?.update_id !== 'number') throw new BadRequestException();
    await this.botService.handle(update);
    return { ok: true };
  }

  /** Bot status for the dashboard: token set, bot identity, webhook state. Never returns the token. */
  @Get('bot')
  @Requires('settings.read')
  async status() {
    const [token, secret, url] = await Promise.all([
      this.secrets.get('telegram.bot_token'), this.secrets.get('telegram.webhook_secret'), this.publicUrl(),
    ]);
    if (!token) return { configured: false, reason: 'token_missing' };
    try {
      const api = await this.bot.get();
      const [me, hook] = await Promise.all([
        api.call<{ id: number; username: string; first_name: string }>('getMe', {}),
        api.call<{ url: string; pending_update_count: number; last_error_message?: string; last_error_date?: number }>('getWebhookInfo', {}),
      ]);
      const expected = url ? `${url}/api/telegram/webhook` : null;
      return {
        configured: true, bot: { id: me.id, username: me.username, name: me.first_name },
        webhook: { url: hook.url || null, expected_url: expected, connected: !!expected && hook.url === expected, pending: hook.pending_update_count, last_error: hook.last_error_message ?? null },
        has_webhook_secret: !!secret, public_url: url,
      };
    } catch (e) {
      const invalid = e instanceof TelegramApiError && (e.code === 401 || e.code === 404);
      return { configured: false, reason: invalid ? 'token_invalid' : 'unreachable', error: (e as Error).message.replace(/bot\d+:[\w-]+/g, 'bot***') };
    }
  }

  /** Registers our webhook with Telegram (and the bot's command list). */
  @Post('bot/connect')
  @HttpCode(200)
  @Requires('settings.secrets')
  async connect(@CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const url = await this.publicUrl();
    if (!url) throw new BadRequestException('أدخل «الرابط العام للنظام» في الإعدادات أولاً (يبدأ بـ https://).');
    let secret = await this.secrets.get('telegram.webhook_secret');
    if (!secret) {
      secret = SecretsService.generate();
      await this.secrets.set('telegram.webhook_secret', secret, admin.id);
    }
    const api = await this.bot.get();
    await api.call('setWebhook', { url: `${url}/api/telegram/webhook`, secret_token: secret, allowed_updates: ALLOWED_UPDATES, max_connections: 20 });
    await api.call('setMyCommands', { commands: [{ command: 'start', description: 'القائمة الرئيسية' }] });
    const me = await api.call<{ username: string }>('getMe', {});
    await this.db.insertInto('system_settings').values({ key: 'telegram.bot_username', value: JSON.stringify(me.username), updated_by: admin.id })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(me.username), updated_at: new Date() })).execute();
    await this.audit.log({ admin, action: 'telegram.bot.connect', entityType: 'bot', entityId: me.username, after: { webhook: `${url}/api/telegram/webhook` }, req });
    return this.status();
  }

  private async publicUrl() {
    const v = (await this.db.selectFrom('system_settings').select('value').where('key', '=', 'app.public_url').executeTakeFirst())?.value;
    return typeof v === 'string' ? v : null;
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
