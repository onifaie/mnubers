import { Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { sql } from 'kysely';
import type { Request } from 'express';
import type { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires, assertServiceScope } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Database } from '../../db/db';
import { TelegramGroupInput, TelegramGroupUpdate, TelegramServiceInput, TelegramServiceUpdate } from './schemas';

/** Telegram services (e.g. "VIP") and the chats each one grants. Plans live under /services/:id/plans like any service. */
@Controller('telegram')
export class TelegramController {
  constructor(@Inject(DB) private readonly db: Database, @Inject(AuditService) private readonly audit: AuditService) {}

  @Get('services')
  @Requires('telegram.read')
  async list(@CurrentAdmin() admin: AdminPrincipal) {
    const services = await this.db.selectFrom('services as s')
      .selectAll('s')
      .select((eb) => [
        eb.selectFrom('plans').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('archived_at', 'is', null).as('plans_count'),
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('service_id', '=', 's.id').where('status', '=', 'active').as('active_subscriptions'),
      ])
      .where('s.type', '=', 'telegram').where('s.archived_at', 'is', null)
      .$if(!!admin.serviceScope, (q) => q.where('s.id', 'in', admin.serviceScope!))
      .orderBy('s.sort_order').execute();
    if (!services.length) return [];
    const groups = await this.db.selectFrom('telegram_groups').selectAll().where('service_id', 'in', services.map((s) => s.id)).where('archived_at', 'is', null).execute();
    return services.map((s) => ({ ...s, groups: groups.filter((g) => g.service_id === s.id) }));
  }

  @Post('services')
  @Requires('telegram.write')
  async create(@Body(new ZodPipe(TelegramServiceInput)) b: z.infer<typeof TelegramServiceInput>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    return this.db.transaction().execute(async (trx) => {
      const s = await trx.insertInto('services').values({ ...b, type: 'telegram', description: b.description ?? null }).returningAll().executeTakeFirstOrThrow();
      await this.audit.log({ admin, action: 'telegram.service.create', entityType: 'service', entityId: s.id, after: b, req }, trx);
      return s;
    });
  }

  @Patch('services/:id')
  @Requires('telegram.write')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TelegramServiceUpdate)) b: z.infer<typeof TelegramServiceUpdate>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, id);
    const s = await this.db.updateTable('services').set({ ...b, updated_at: new Date() }).where('id', '=', id).where('type', '=', 'telegram').returningAll().executeTakeFirst();
    if (!s) throw new NotFoundException('خدمة Telegram غير موجودة');
    await this.audit.log({ admin, action: 'telegram.service.update', entityType: 'service', entityId: id, after: b, req });
    return s;
  }

  /** The bot's admin rights are checked in phase 5, when the bot exists; until then bot_rights_ok stays false. */
  @Post('services/:id/groups')
  @Requires('telegram.write')
  async addGroup(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TelegramGroupInput)) b: z.infer<typeof TelegramGroupInput>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, id);
    const s = await this.db.selectFrom('services').select('id').where('id', '=', id).where('type', '=', 'telegram').executeTakeFirst();
    if (!s) throw new NotFoundException('خدمة Telegram غير موجودة');
    const g = await this.db.insertInto('telegram_groups').values({ ...b, service_id: id, title: b.title ?? null }).returningAll().executeTakeFirstOrThrow();
    await this.audit.log({ admin, action: 'telegram.group.create', entityType: 'telegram_group', entityId: g.id, after: b, req });
    return g;
  }

  @Patch('groups/:id')
  @Requires('telegram.write')
  async updateGroup(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TelegramGroupUpdate)) b: z.infer<typeof TelegramGroupUpdate>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const g = await this.db.updateTable('telegram_groups').set({ ...b, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirst();
    if (!g) throw new NotFoundException('القروب غير موجود');
    await this.audit.log({ admin, action: 'telegram.group.update', entityType: 'telegram_group', entityId: id, after: b, req });
    return g;
  }

  @Post('groups/:id/archive')
  @Requires('telegram.write')
  async archiveGroup(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const g = await this.db.updateTable('telegram_groups').set({ archived_at: new Date(), is_active: false }).where('id', '=', id).returningAll().executeTakeFirst();
    if (!g) throw new NotFoundException('القروب غير موجود');
    await this.audit.log({ admin, action: 'telegram.group.archive', entityType: 'telegram_group', entityId: id, req });
    return g;
  }
}
