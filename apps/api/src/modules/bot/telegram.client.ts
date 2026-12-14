/** Minimal Telegram Bot API client. Only the methods the system uses. */
export type InlineButton = { text: string; callback_data?: string; url?: string };
export type InlineKeyboard = InlineButton[][];
export interface SendOptions {
  reply_markup?: { inline_keyboard: InlineKeyboard } | { keyboard: { text: string; request_contact?: boolean }[][]; resize_keyboard?: boolean; one_time_keyboard?: boolean } | { remove_keyboard: true };
  disable_web_page_preview?: boolean;
}

export interface TelegramApi {
  call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T>;
}

export class TelegramApiError extends Error {
  constructor(public readonly method: string, public readonly code: number, public readonly description: string) {
    super(`Telegram ${method}: ${code} ${description}`);
  }
}

export class HttpTelegramApi implements TelegramApi {
  constructor(private readonly token: string, private readonly base = 'https://api.telegram.org') {}

  async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; error_code?: number; description?: string };
      if (!data.ok) throw new TelegramApiError(method, data.error_code ?? res.status, data.description ?? 'unknown');
      return data.result as T;
    } finally {
      clearTimeout(t);
    }
  }
}

/** Escapes text for parse_mode HTML. All data from the DB or users goes through this. */
export const h = (s: unknown) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
