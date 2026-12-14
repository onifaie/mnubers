import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { SecretsService } from '../settings/secrets.service';
import { HttpTelegramApi, type TelegramApi } from './telegram.client';

/** Builds the Telegram client from the token the owner saved in the dashboard. Rebuilt when the token changes. */
@Injectable()
export class BotApi {
  private cached?: { token: string; api: TelegramApi };
  private factory: (token: string) => TelegramApi = (t) => new HttpTelegramApi(t);

  constructor(@Inject(SecretsService) private readonly secrets: SecretsService) {}

  /** Tests swap the transport; production always uses HTTPS to api.telegram.org. */
  setFactory(f: (token: string) => TelegramApi) {
    this.factory = f;
    this.cached = undefined;
  }

  async get(): Promise<TelegramApi> {
    const token = await this.secrets.get('telegram.bot_token');
    if (!token) throw new ServiceUnavailableException('لم يُدخل Token البوت بعد. أضفه من صفحة الإعدادات والتكامل.');
    if (this.cached?.token !== token) this.cached = { token, api: this.factory(token) };
    return this.cached.api;
  }
}
