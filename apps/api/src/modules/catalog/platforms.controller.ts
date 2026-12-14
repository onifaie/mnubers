import {
  BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Req, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Request } from 'express';
import type { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires, assertServiceScope } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { encrypt } from '../../common/crypto';
import { CONFIG, DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Config } from '../../config';
import type { Database } from '../../db/db';
import { ConnectionUpdate, PlatformCreate, PlatformUpdate } from './schemas';

const LOGO_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
// Magic numbers, so a renamed file of another type is refused.
const SIGNATURES: Record<string, number[]> = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], webp: [0x52, 0x49, 0x46, 0x46] };

@Controller('platforms')
export class PlatformsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Cards for "إدارة المنصات التحليلية": settings plus live counts. */
  @Get()
  @Requires('platforms.read')
  async list(@CurrentAdmin() admin: AdminPrincipal) {
    const rows = await this.base()
      .where('s.archived_at', 'is', null)
      .$if(!!admin.serviceScope, (q) => q.where('s.id', 'in', admin.serviceScope!))
      .orderBy('s.sort_order')
      .execute();
    return rows.map(shape);
  }

  @Get(':id')
  @Requires('platforms.read')
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal) {
    assertServiceScope(admin, id);
    const row = await this.base().where('s.id', '=', id).executeTakeFirst();
    if (!row) throw new NotFoundException('المنصة غير موجودة');
    return shape(row);
  }

  /** A future platform: a new service row + adapter key. Its adapter code ships separately; until then it runs in manual mode. */
  @Post()
  @Requires('platforms.write')
  async create(@Body(new ZodPipe(PlatformCreate)) b: z.infer<typeof PlatformCreate>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const id = await this.db.transaction().execute(async (trx) => {
      const max = await trx.selectFrom('services').select(sql<number>`coalesce(max(sort_order),0)`.as('m')).executeTakeFirstOrThrow();
      const s = await trx.insertInto('services')
        .values({ code: b.code, type: 'analytical_platform', display_name: b.display_name, description: b.description ?? null, sort_order: Number(max.m) + 1 })
        .returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('analytical_platforms').values({
        service_id: s.id, adapter_key: b.code, internal_name: b.internal_name, website_url: b.website_url ?? null, login_url: b.login_url ?? null,
      }).execute();
      await trx.insertInto('platform_api_connections').values({ service_id: s.id }).execute();
      await this.audit.log({ admin, action: 'platform.create', entityType: 'service', entityId: s.id, after: b, req }, trx);
      return s.id;
    });
    return this.get(id, admin);
  }

  /** Renaming changes display data only: the service id and code that orders and subscriptions point at never change. */
  @Patch(':id')
  @Requires('platforms.write')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(PlatformUpdate)) b: z.infer<typeof PlatformUpdate>,
    @CurrentAdmin() admin: AdminPrincipal,
    @Req() req: Request,
  ) {
    assertServiceScope(admin, id);
    const before = await this.get(id, admin);
    await this.db.transaction().execute(async (trx) => {
      const svc = pick(b, ['display_name', 'description', 'is_visible', 'sort_order']);
      if (Object.keys(svc).length) await trx.updateTable('services').set({ ...svc, updated_at: new Date() }).where('id', '=', id).execute();
      const plat = pick(b, ['internal_name', 'website_url', 'login_url', 'is_enabled', 'username_rule']);
      if (Object.keys(plat).length) await trx.updateTable('analytical_platforms').set({ ...plat, updated_at: new Date() }).where('service_id', '=', id).execute();
      await this.audit.log({ admin, action: 'platform.update', entityType: 'service', entityId: id, before: pick(before, Object.keys(b) as never), after: b, req }, trx);
    });
    return this.get(id, admin);
  }

  @Put(':id/logo')
  @Requires('platforms.write')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1024 * 1024 } }))
  async logo(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentAdmin() admin: AdminPrincipal,
    @Req() req: Request,
  ) {
    assertServiceScope(admin, id);
    const ext = file && LOGO_TYPES[file.mimetype];
    if (!file || !ext || !SIGNATURES[ext].every((b, i) => file.buffer[i] === b)) {
      throw new BadRequestException('الشعار يجب أن يكون PNG أو JPG أو WebP بحجم 1MB كحد أقصى');
    }
    await this.get(id, admin);
    const dir = join(this.cfg.UPLOAD_DIR, 'logos');
    mkdirSync(dir, { recursive: true });
    const name = `${randomUUID()}.${ext}`;
    writeFileSync(join(dir, name), file.buffer);
    const path = `/uploads/logos/${name}`;
    await this.db.updateTable('analytical_platforms').set({ logo_path: path, updated_at: new Date() }).where('service_id', '=', id).execute();
    await this.audit.log({ admin, action: 'platform.logo', entityType: 'service', entityId: id, after: { logo_path: path }, req });
    return { logo_path: path };
  }

  @Get(':id/connection')
  @Requires('platforms.read')
  async connection(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal) {
    assertServiceScope(admin, id);
    const c = await this.db.selectFrom('platform_api_connections')
      .select(['base_url', 'auth_type', 'mode', 'capabilities', 'last_health_at', 'last_health_ok', 'updated_at', sql<boolean>`secret_ciphertext is not null`.as('has_secret')])
      .where('service_id', '=', id).executeTakeFirst();
    if (!c) throw new NotFoundException('المنصة غير موجودة');
    return c;
  }

  /** The secret is encrypted at rest and never returned; responses only say whether one is set. */
  @Put(':id/connection')
  @Requires('platforms.write', 'platforms.secrets')
  async setConnection(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ConnectionUpdate)) b: z.infer<typeof ConnectionUpdate>,
    @CurrentAdmin() admin: AdminPrincipal,
    @Req() req: Request,
  ) {
    assertServiceScope(admin, id);
    const { secret, capabilities, ...rest } = b;
    const set: Record<string, unknown> = { ...rest, updated_at: new Date() };
    if (capabilities) set.capabilities = JSON.stringify(capabilities);
    if (secret !== undefined) {
      set.secret_ciphertext = secret === '' ? null : encrypt(secret, this.cfg.ENCRYPTION_KEY);
      set.secret_key_id = secret === '' ? null : this.cfg.ENCRYPTION_KEY_ID;
    }
    const r = await this.db.updateTable('platform_api_connections').set(set).where('service_id', '=', id).executeTakeFirst();
    if (!r.numUpdatedRows) throw new NotFoundException('المنصة غير موجودة');
    await this.audit.log({ admin, action: 'platform.connection.update', entityType: 'service', entityId: id, after: { ...rest, capabilities, secret_changed: secret !== undefined }, req });
    return this.connection(id, admin);
  }

  private base() {
    const now = sql<Date>`now()`;
    return this.db
      .selectFrom('services as s')
      .innerJoin('analytical_platforms as p', 'p.service_id', 's.id')
      .innerJoin('platform_api_connections as c', 'c.service_id', 's.id')
      .select((eb) => [
        's.id', 's.code', 's.display_name', 's.description', 's.is_visible', 's.sort_order', 's.updated_at',
        'p.adapter_key', 'p.internal_name', 'p.logo_path', 'p.website_url', 'p.login_url', 'p.is_enabled', 'p.username_rule',
        'c.mode as api_mode', 'c.last_health_ok',
        eb.selectFrom('subscriptions').select(sql<number>`count(distinct user_id)::int`.as('n')).whereRef('service_id', '=', 's.id').as('subscribers'),
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('status', '=', 'active').as('active_subscriptions'),
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('status', '=', 'active').where('ends_at', '<', sql<Date>`${now} + interval '3 days'`).as('expiring_soon'),
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('status', '=', 'expired').as('expired_subscriptions'),
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('status', '=', 'suspended').as('suspended_subscriptions'),
        eb.selectFrom('platform_accounts').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('status', '=', 'active').as('active_accounts'),
        eb.selectFrom('plans').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('archived_at', 'is', null).as('plans_count'),
      ]);
  }
}

function shape<T extends Record<string, unknown>>(r: T) {
  return {
    ...r,
    stats: {
      subscribers: r.subscribers ?? 0, active_subscriptions: r.active_subscriptions ?? 0, expiring_soon: r.expiring_soon ?? 0,
      expired_subscriptions: r.expired_subscriptions ?? 0, suspended_subscriptions: r.suspended_subscriptions ?? 0,
      active_accounts: r.active_accounts ?? 0, plans_count: r.plans_count ?? 0,
    },
  };
}

export function pick<T extends object, K extends keyof T>(o: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (k in o && (o as Record<K, unknown>)[k] !== undefined) out[k] = o[k];
  return out;
}
