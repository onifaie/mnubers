import { Controller, Get, Inject, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requires } from '../../common/auth';
import { DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Database } from '../../db/db';

const Q = z.object({
  entity_type: z.string().max(60).optional(),
  entity_id: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().optional(),
});

@Controller('audit')
export class AuditController {
  constructor(@Inject(DB) private readonly db: Database) {}

  @Get()
  @Requires('audit.read')
  list(@Query(new ZodPipe(Q)) q: z.infer<typeof Q>) {
    return this.db.selectFrom('audit_logs as l').leftJoin('admin_users as a', 'a.id', 'l.admin_user_id')
      .select(['l.id', 'l.actor', 'l.action', 'l.entity_type', 'l.entity_id', 'l.before', 'l.after', 'l.ip', 'l.created_at', 'a.name as admin_name'])
      .$if(!!q.entity_type, (x) => x.where('l.entity_type', '=', q.entity_type!))
      .$if(!!q.entity_id, (x) => x.where('l.entity_id', '=', q.entity_id!))
      .$if(!!q.before, (x) => x.where('l.id', '<', String(q.before)))
      .orderBy('l.id', 'desc').limit(q.limit).execute();
  }
}
