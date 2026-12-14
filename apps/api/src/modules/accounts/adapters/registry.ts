import { Inject, Injectable } from '@nestjs/common';
import { decrypt } from '../../../common/crypto';
import { CONFIG, DB } from '../../../common/tokens';
import type { Config } from '../../../config';
import type { Database } from '../../../db/db';
import { HttpPlatformAdapter } from './http.adapter';
import { ManualPlatformAdapter } from './manual.adapter';
import type { PlatformAdapter } from './types';

export const ADAPTER_FACTORY = Symbol('ADAPTER_FACTORY');

/** Picks the adapter for a platform from its dashboard settings. Each platform only ever sees its own secret. */
@Injectable()
export class AdapterRegistry {
  constructor(@Inject(DB) private readonly db: Database, @Inject(CONFIG) private readonly cfg: Config) {}

  async for(serviceId: string): Promise<PlatformAdapter> {
    const c = await this.db.selectFrom('platform_api_connections').select(['mode', 'base_url', 'secret_ciphertext'])
      .where('service_id', '=', serviceId).executeTakeFirst();
    if (!c || c.mode !== 'api' || !c.base_url || !c.secret_ciphertext) return new ManualPlatformAdapter();
    return new HttpPlatformAdapter(c.base_url, decrypt(c.secret_ciphertext, this.cfg.ENCRYPTION_KEY));
  }
}
