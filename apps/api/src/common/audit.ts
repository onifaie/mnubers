import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { Kysely, Transaction } from 'kysely';
import type { DB as Schema } from '../db/types';
import { DB } from './tokens';
import type { Database } from '../db/db';
import type { AdminPrincipal } from './auth';

const SECRET_KEYS = /secret|password|token|ciphertext/i;

/** Drops anything secret-looking before it reaches the audit log. */
export function redact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEYS.test(k) ? '[redacted]' : redact(x)]));
  }
  return v;
}

export interface AuditEntry {
  admin: AdminPrincipal;
  action: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  req?: Request;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Database) {}

  async log(e: AuditEntry, trx?: Transaction<Schema> | Kysely<Schema>) {
    await (trx ?? this.db)
      .insertInto('audit_logs')
      .values({
        actor: 'admin',
        admin_user_id: e.admin.id,
        action: e.action,
        entity_type: e.entityType,
        entity_id: e.entityId ?? null,
        before: e.before === undefined ? null : JSON.stringify(redact(e.before)),
        after: e.after === undefined ? null : JSON.stringify(redact(e.after)),
        ip: e.req?.ip ?? null,
        user_agent: e.req?.get?.('user-agent') ?? null,
      })
      .execute();
  }
}
