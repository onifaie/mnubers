import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { decrypt, encrypt } from '../../common/crypto';
import { CONFIG, DB } from '../../common/tokens';
import type { Config } from '../../config';
import type { Database } from '../../db/db';
import { SECRET_DEFS, type SecretKey } from './definitions';

@Injectable()
export class SecretsService {
  constructor(@Inject(DB) private readonly db: Database, @Inject(CONFIG) private readonly cfg: Config) {}

  /** Decrypted value for internal use (bot, Salla client). Never send it to a client. */
  async get(key: SecretKey): Promise<string | null> {
    const row = await this.db.selectFrom('integration_secrets').select('ciphertext').where('key', '=', key).executeTakeFirst();
    return row ? decrypt(row.ciphertext, this.cfg.ENCRYPTION_KEY) : null;
  }

  async status() {
    const rows = await this.db.selectFrom('integration_secrets').select(['key', 'hint', 'updated_at']).execute();
    return SECRET_DEFS.map((d) => {
      const r = rows.find((x) => x.key === d.key);
      return { key: d.key, group: d.group, label: d.label, hint: d.hint, can_generate: d.generate, is_set: !!r, last4: r?.hint ?? null, updated_at: r?.updated_at ?? null };
    });
  }

  async set(key: SecretKey, value: string, adminId: string) {
    await this.db.insertInto('integration_secrets')
      .values({ key, ciphertext: encrypt(value, this.cfg.ENCRYPTION_KEY), key_id: this.cfg.ENCRYPTION_KEY_ID, hint: value.slice(-4), updated_by: adminId })
      .onConflict((oc) => oc.column('key').doUpdateSet((eb) => ({
        ciphertext: eb.ref('excluded.ciphertext'), key_id: eb.ref('excluded.key_id'), hint: eb.ref('excluded.hint'), updated_by: eb.ref('excluded.updated_by'), updated_at: new Date(),
      })))
      .execute();
  }

  async clear(key: SecretKey) {
    await this.db.deleteFrom('integration_secrets').where('key', '=', key).execute();
  }

  static generate() {
    return randomBytes(32).toString('base64url');
  }
}
