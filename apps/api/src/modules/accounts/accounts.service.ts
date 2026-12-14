import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { sql } from 'kysely';
import { decrypt, encrypt } from '../../common/crypto';
import { CONFIG, DB } from '../../common/tokens';
import type { Config } from '../../config';
import type { Database } from '../../db/db';
import { AdapterRegistry } from './adapters/registry';
import { AdapterError, ManualRequired, type PlatformAdapter } from './adapters/types';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
/** 16 characters from an unambiguous alphabet, at least one upper, lower and digit. */
export function generatePassword(len = 16) {
  for (;;) {
    const p = Array.from({ length: len }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    if (/[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p)) return p;
  }
}

export type EnsureResult =
  | { outcome: 'created' | 'extended'; accountId: string; username: string; credentialId?: string }
  | { outcome: 'manual_pending'; accountId: string; username: string; credentialId?: string }
  | { outcome: 'failed'; accountId: string; username: string; error: string; retryable: boolean };

/**
 * Accounts on the analytical platforms. One account per customer per platform (DB-enforced), so
 * platform 1 logins never work on platform 2. Passwords are never stored in clear: a temporary one is
 * kept encrypted only until it is delivered or expires.
 */
@Injectable()
export class AccountsService {
  private readonly log = new Logger('Accounts');

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(AdapterRegistry) private readonly adapters: AdapterRegistry,
  ) {}

  /**
   * Makes sure the customer has a working account on this platform with access until `accessUntil`.
   * Existing account → extend it (no duplicate). New → create remotely, or queue a manual task.
   * Safe to call again after a failure: every remote call carries an idempotency key.
   */
  async ensureAccount(userId: string, serviceId: string, accessUntil: Date | null): Promise<EnsureResult> {
    const user = await this.db.selectFrom('users').select(['id', 'telegram_user_id']).where('id', '=', userId).executeTakeFirst();
    if (!user) throw new NotFoundException('المستخدم غير موجود');
    const platform = await this.db.selectFrom('analytical_platforms').select(['service_id', 'username_rule', 'is_enabled']).where('service_id', '=', serviceId).executeTakeFirst();
    if (!platform) throw new BadRequestException('الخدمة ليست منصة تحليلية');

    let account = await this.db.selectFrom('platform_accounts').selectAll().where('user_id', '=', userId).where('service_id', '=', serviceId).executeTakeFirst();
    const adapter = await this.adapters.for(serviceId);

    if (account && account.external_account_id && account.status !== 'failed') {
      return this.extend(adapter, account, accessUntil);
    }

    if (!account) {
      const username = await this.freeUsername(serviceId, platform.username_rule.replace('{telegram_user_id}', user.telegram_user_id));
      account = await this.db.insertInto('platform_accounts')
        .values({ user_id: userId, service_id: serviceId, username, status: 'provisioning', access_until: accessUntil })
        .onConflict((oc) => oc.columns(['user_id', 'service_id']).doUpdateSet({ updated_at: new Date() }))
        .returningAll().executeTakeFirstOrThrow();
    }

    try {
      const existing = await adapter.findAccount(user.telegram_user_id);
      if (existing) {
        await this.db.updateTable('platform_accounts').set({ external_account_id: existing.id, username: existing.username, status: 'active', last_error: null, updated_at: new Date() })
          .where('id', '=', account.id).execute();
        return this.extend(adapter, { ...account, external_account_id: existing.id }, accessUntil);
      }
      const password = generatePassword();
      const remote = await adapter.createAccount(
        { external_ref: user.telegram_user_id, username: account.username, password, access_until: accessUntil },
        `create:${account.id}`,
      );
      const credentialId = await this.storeCredential(account.id, password);
      await this.db.updateTable('platform_accounts').set({
        external_account_id: remote.id, username: remote.username ?? account.username, status: 'active', access_until: accessUntil,
        must_change_password: true, last_error: null, updated_at: new Date(),
      }).where('id', '=', account.id).execute();
      return { outcome: 'created', accountId: account.id, username: remote.username ?? account.username, credentialId };
    } catch (e) {
      if (e instanceof ManualRequired) return this.queueManualCreate(account.id, serviceId, account.username, accessUntil);
      return this.fail(account.id, account.username, e);
    }
  }

  /** Admin or expiry: turn access off on this platform only. */
  async setStatus(accountId: string, status: 'active' | 'disabled', reason: string) {
    const acc = await this.get(accountId);
    const adapter = await this.adapters.for(acc.service_id);
    try {
      if (!acc.external_account_id) throw new ManualRequired();
      await adapter.setStatus(acc.external_account_id, status, `${status}:${acc.id}:${Date.now()}`);
      await this.db.updateTable('platform_accounts').set({ status, last_error: null, updated_at: new Date() }).where('id', '=', acc.id).execute();
      return { outcome: 'done' as const };
    } catch (e) {
      if (!(e instanceof ManualRequired)) throw toHttp(e);
      // Manual platforms: record our side now and ask an admin to mirror it on the platform.
      await this.db.updateTable('platform_accounts').set({ status, updated_at: new Date() }).where('id', '=', acc.id).execute();
      await this.task(status === 'disabled' ? 'platform.disable' : 'platform.enable', `${status}:${acc.id}:${Date.now()}`, acc.service_id, acc.id, { username: acc.username, reason });
      return { outcome: 'manual_pending' as const };
    }
  }

  async resetPassword(accountId: string) {
    const acc = await this.get(accountId);
    const adapter = await this.adapters.for(acc.service_id);
    const password = generatePassword();
    try {
      if (!acc.external_account_id) throw new ManualRequired();
      await adapter.resetPassword(acc.external_account_id, password, `reset:${acc.id}:${Date.now()}`);
      const credentialId = await this.storeCredential(acc.id, password);
      await this.db.updateTable('platform_accounts').set({ must_change_password: true, updated_at: new Date() }).where('id', '=', acc.id).execute();
      return { outcome: 'done' as const, credentialId };
    } catch (e) {
      if (!(e instanceof ManualRequired)) throw toHttp(e);
      const credentialId = await this.storeCredential(acc.id, password);
      await this.task('platform.reset_password', `reset:${acc.id}:${Date.now()}`, acc.service_id, acc.id, { username: acc.username });
      return { outcome: 'manual_pending' as const, credentialId };
    }
  }

  /** Reads a temporary password once for delivery (bot) or for an admin with the reveal permission. */
  async revealCredential(accountId: string) {
    const c = await this.db.selectFrom('platform_account_credentials').selectAll()
      .where('account_id', '=', accountId).where('purged_at', 'is', null).where('expires_at', '>', new Date())
      .orderBy('created_at', 'desc').executeTakeFirst();
    if (!c || !c.password_ciphertext) return null;
    await this.db.updateTable('platform_account_credentials').set({ reveal_count: sql`reveal_count + 1` }).where('id', '=', c.id).execute();
    return { password: decrypt(c.password_ciphertext, this.cfg.ENCRYPTION_KEY), expires_at: c.expires_at };
  }

  async markDelivered(credentialId: string) {
    await this.db.updateTable('platform_account_credentials').set({ delivered_at: new Date() }).where('id', '=', credentialId).execute();
  }

  /** Wipes expired temporary passwords. Run hourly (scheduled in phase 10). */
  async purgeExpiredCredentials() {
    const r = await this.db.updateTable('platform_account_credentials').set({ password_ciphertext: null, purged_at: new Date() })
      .where('purged_at', 'is', null).where('expires_at', '<=', new Date()).executeTakeFirst();
    return Number(r.numUpdatedRows);
  }

  /** Admin confirms a manual task was done on the platform. */
  async completeManualTask(taskId: string, adminId: string, externalAccountId: string | undefined, note: string | undefined) {
    return this.db.transaction().execute(async (trx) => {
      const t = await trx.selectFrom('integration_tasks').selectAll().where('id', '=', taskId).where('manual', '=', true).forUpdate().executeTakeFirst();
      if (!t) throw new NotFoundException('المهمة غير موجودة');
      if (t.status === 'done') throw new BadRequestException('المهمة منجزة مسبقاً');
      if (t.kind === 'platform.create') {
        if (!externalAccountId) throw new BadRequestException({ message: 'أدخل رقم الحساب في المنصة', errors: [{ path: 'external_account_id', message: 'مطلوب لإنشاء الحساب' }] });
        const clash = await trx.selectFrom('platform_accounts').select('id')
          .where('service_id', '=', t.service_id!).where('external_account_id', '=', externalAccountId).where('id', '!=', t.account_id!).executeTakeFirst();
        if (clash) throw new BadRequestException({ message: 'رقم الحساب هذا مربوط بعميل آخر في المنصة نفسها', errors: [{ path: 'external_account_id', message: 'مستخدم لعميل آخر' }] });
        await trx.updateTable('platform_accounts').set({ external_account_id: externalAccountId, status: 'active', last_error: null, updated_at: new Date() })
          .where('id', '=', t.account_id!).execute();
      }
      return trx.updateTable('integration_tasks').set({ status: 'done', completed_by: adminId, completed_at: new Date(), note: note ?? null, updated_at: new Date() })
        .where('id', '=', taskId).returningAll().executeTakeFirstOrThrow();
    });
  }

  async get(id: string) {
    const a = await this.db.selectFrom('platform_accounts').selectAll().where('id', '=', id).executeTakeFirst();
    if (!a) throw new NotFoundException('الحساب غير موجود');
    return a;
  }

  // ---------- internals ----------

  private async extend(adapter: PlatformAdapter, acc: { id: string; username: string; service_id: string; external_account_id: string | null }, until: Date | null): Promise<EnsureResult> {
    try {
      await adapter.setAccessUntil(acc.external_account_id!, until, `extend:${acc.id}:${until?.toISOString() ?? 'none'}`);
      await this.db.updateTable('platform_accounts').set({ access_until: until, status: 'active', last_error: null, updated_at: new Date() }).where('id', '=', acc.id).execute();
      return { outcome: 'extended', accountId: acc.id, username: acc.username };
    } catch (e) {
      if (e instanceof ManualRequired) {
        await this.db.updateTable('platform_accounts').set({ access_until: until, updated_at: new Date() }).where('id', '=', acc.id).execute();
        await this.task('platform.extend', `extend:${acc.id}:${until?.toISOString() ?? 'none'}`, acc.service_id, acc.id, { username: acc.username, access_until: until });
        return { outcome: 'manual_pending', accountId: acc.id, username: acc.username };
      }
      return this.fail(acc.id, acc.username, e);
    }
  }

  private async queueManualCreate(accountId: string, serviceId: string, username: string, until: Date | null): Promise<EnsureResult> {
    // The admin needs a password to type into the platform; it stays encrypted and is revealed only with permission.
    const existing = await this.db.selectFrom('platform_account_credentials').select('id').where('account_id', '=', accountId).where('purged_at', 'is', null).executeTakeFirst();
    const credentialId = existing?.id ?? (await this.storeCredential(accountId, generatePassword()));
    await this.db.updateTable('platform_accounts').set({ status: 'manual_pending', access_until: until, updated_at: new Date() }).where('id', '=', accountId).execute();
    await this.task('platform.create', `create:${accountId}`, serviceId, accountId, { username, access_until: until });
    return { outcome: 'manual_pending', accountId, username, credentialId };
  }

  private async fail(accountId: string, username: string, e: unknown): Promise<EnsureResult> {
    const err = e instanceof Error ? e.message : String(e);
    const retryable = e instanceof AdapterError ? e.retryable : false;
    this.log.warn(`account ${accountId}: ${err}`);
    await this.db.updateTable('platform_accounts').set({ status: 'failed', last_error: err.slice(0, 500), updated_at: new Date() }).where('id', '=', accountId).execute();
    return { outcome: 'failed', accountId, username, error: err, retryable };
  }

  private async storeCredential(accountId: string, password: string) {
    const ttl = await this.db.selectFrom('system_settings').select('value').where('key', '=', 'credentials.ttl_hours').executeTakeFirst();
    const hours = Number(ttl?.value ?? 24);
    const r = await this.db.insertInto('platform_account_credentials').values({
      account_id: accountId,
      password_ciphertext: encrypt(password, this.cfg.ENCRYPTION_KEY),
      key_id: this.cfg.ENCRYPTION_KEY_ID,
      expires_at: new Date(Date.now() + hours * 3600_000),
    }).returning('id').executeTakeFirstOrThrow();
    return r.id;
  }

  private async task(kind: string, key: string, serviceId: string, accountId: string, payload: Record<string, unknown>) {
    await this.db.insertInto('integration_tasks')
      .values({ kind, idempotency_key: key, service_id: serviceId, account_id: accountId, manual: true, payload: JSON.stringify(payload) })
      .onConflict((oc) => oc.column('idempotency_key').doNothing()).execute();
  }

  /** tg123 → tg123, tg123_2, ... if the name is already taken on that platform. */
  private async freeUsername(serviceId: string, base: string) {
    const taken = new Set((await this.db.selectFrom('platform_accounts').select('username').where('service_id', '=', serviceId).where('username', 'like', `${base}%`).execute()).map((r) => r.username));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
  }
}

function toHttp(e: unknown) {
  if (e instanceof AdapterError) return new BadRequestException(`تعذّر الاتصال بالمنصة: ${e.message}`);
  return e;
}
