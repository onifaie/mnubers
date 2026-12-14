import { Controller, Get, Inject } from '@nestjs/common';
import { sql } from 'kysely';
import { Public } from '../common/auth';
import { DB } from '../common/tokens';
import type { Database } from '../db/db';

@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Database) {}

  @Public()
  @Get()
  async health() {
    await sql`select 1`.execute(this.db);
    return { ok: true };
  }
}
