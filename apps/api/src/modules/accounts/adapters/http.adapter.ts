import { AdapterError, type CreateAccountInput, type PlatformAdapter, type RemoteAccount } from './types';

/**
 * Generic REST adapter. Any platform (including the Lovable apps) that exposes the endpoints in
 * docs/platform-api-contract.md works with it, configured from the dashboard: base URL + bearer key.
 */
export class HttpPlatformAdapter implements PlatformAdapter {
  readonly mode = 'api' as const;

  constructor(private readonly baseUrl: string, private readonly secret: string, private readonly timeoutMs = 10_000) {}

  async createAccount(input: CreateAccountInput, key: string) {
    return this.call<RemoteAccount>('POST', '/accounts', key, {
      external_ref: input.external_ref,
      username: input.username,
      password: input.password,
      access_until: input.access_until?.toISOString() ?? null,
      must_change_password: true,
    });
  }

  async findAccount(externalRef: string) {
    try {
      return await this.call<RemoteAccount>('GET', `/accounts?external_ref=${encodeURIComponent(externalRef)}`);
    } catch (e) {
      if (e instanceof AdapterError && e.status === 404) return null;
      throw e;
    }
  }

  async setAccessUntil(id: string, until: Date | null, key: string) {
    await this.call('PATCH', `/accounts/${encodeURIComponent(id)}`, key, { access_until: until?.toISOString() ?? null });
  }

  async setStatus(id: string, status: 'active' | 'disabled', key: string) {
    await this.call('PATCH', `/accounts/${encodeURIComponent(id)}`, key, { status });
  }

  async resetPassword(id: string, password: string, key: string) {
    await this.call('POST', `/accounts/${encodeURIComponent(id)}/reset-password`, key, { password, must_change_password: true });
  }

  async health() {
    try {
      await this.call('GET', '/health');
      return true;
    } catch {
      return false;
    }
  }

  private async call<T>(method: string, path: string, idempotencyKey?: string, body?: unknown): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(this.baseUrl.replace(/\/+$/, '') + path, {
        method,
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${this.secret}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new AdapterError(`Platform unreachable: ${(e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message}`, true);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      // Never echo the request (it may hold a password); the platform's own message is enough.
      const text = (await res.text().catch(() => '')).slice(0, 300);
      throw new AdapterError(`Platform ${method} ${path.split('?')[0]} → ${res.status} ${text}`, res.status >= 500 || res.status === 429, res.status);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
}
