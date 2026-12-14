import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { sql } from 'kysely';
import type { Request } from 'express';
import type { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires, assertServiceScope } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Database } from '../../db/db';
import { PlanInput, PlanOrder, PlanUpdate } from './schemas';

/**
 * Plans of one service. Each service's plans are fully independent:
 * every query is filtered by service_id, and a plan can never move to another service.
 * Plans are archived, never deleted, so old subscriptions keep their history.
 */
@Controller()
export class PlansController {
  constructor(@Inject(DB) private readonly db: Database, @Inject(AuditService) private readonly audit: AuditService) {}

  @Get('services/:serviceId/plans')
  @Requires('plans.read')
  async list(@Param('serviceId', ParseUUIDPipe) serviceId: string, @Query('archived') archived: string | undefined, @CurrentAdmin() admin: AdminPrincipal) {
    assertServiceScope(admin, serviceId);
    const svc = await this.service(serviceId);
    const plans = await this.db.selectFrom('plans as p')
      .selectAll('p')
      .select((eb) => [
        eb.selectFrom('subscriptions').select(sql<number>`count(*)::int`.as('n')).whereRef('plan_id', '=', 'p.id').where('status', '=', 'active').as('active_subscriptions'),
        eb.selectFrom('product_service_mappings').select(sql<number>`count(*)::int`.as('n')).whereRef('plan_id', '=', 'p.id').as('products_count'),
      ])
      .where('p.service_id', '=', serviceId)
      .$if(archived !== 'true', (q) => q.where('p.archived_at', 'is', null))
      .orderBy('p.sort_order').orderBy('p.created_at')
      .execute();
    return { service: svc, plans };
  }

  @Post('services/:serviceId/plans')
  @Requires('plans.write')
  async create(
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Body(new ZodPipe(PlanInput)) b: z.infer<typeof PlanInput>,
    @CurrentAdmin() admin: AdminPrincipal,
    @Req() req: Request,
  ) {
    assertServiceScope(admin, serviceId);
    await this.service(serviceId);
    return this.db.transaction().execute(async (trx) => {
      const plan = await trx.insertInto('plans').values({ ...b, service_id: serviceId, price: b.price.toFixed(2) }).returningAll().executeTakeFirstOrThrow();
      await this.audit.log({ admin, action: 'plan.create', entityType: 'plan', entityId: plan.id, after: plan, req }, trx);
      return plan;
    });
  }

  @Patch('plans/:id')
  @Requires('plans.write')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PlanUpdate)) b: z.infer<typeof PlanUpdate>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const before = await this.plan(id, admin);
    return this.db.transaction().execute(async (trx) => {
      const plan = await trx.updateTable('plans')
        .set({ ...b, ...(b.price !== undefined ? { price: b.price.toFixed(2) } : {}), updated_at: new Date() })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      await this.audit.log({ admin, action: 'plan.update', entityType: 'plan', entityId: id, before, after: plan, req }, trx);
      return plan;
    });
  }

  /** Hides the plan from customers and new sales; existing subscriptions are untouched. */
  @Post('plans/:id/archive')
  @HttpCode(200)
  @Requires('plans.write')
  async archive(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    await this.plan(id, admin);
    const plan = await this.db.updateTable('plans').set({ archived_at: new Date(), is_active: false, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await this.audit.log({ admin, action: 'plan.archive', entityType: 'plan', entityId: id, req });
    return plan;
  }

  @Post('plans/:id/restore')
  @HttpCode(200)
  @Requires('plans.write')
  async restore(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    await this.plan(id, admin);
    const plan = await this.db.updateTable('plans').set({ archived_at: null, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await this.audit.log({ admin, action: 'plan.restore', entityType: 'plan', entityId: id, req });
    return plan;
  }

  /** Sets display order in the bot; ids must all belong to this service. */
  @Put('services/:serviceId/plans/order')
  @Requires('plans.write')
  async reorder(@Param('serviceId', ParseUUIDPipe) serviceId: string, @Body(new ZodPipe(PlanOrder)) b: z.infer<typeof PlanOrder>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, serviceId);
    await this.db.transaction().execute(async (trx) => {
      const owned = await trx.selectFrom('plans').select('id').where('service_id', '=', serviceId).where('id', 'in', b.ids).execute();
      if (owned.length !== new Set(b.ids).size) throw new NotFoundException('باقة لا تتبع هذه الخدمة');
      for (const [i, id] of b.ids.entries()) await trx.updateTable('plans').set({ sort_order: i + 1 }).where('id', '=', id).execute();
      await this.audit.log({ admin, action: 'plan.reorder', entityType: 'service', entityId: serviceId, after: b.ids, req }, trx);
    });
    return this.list(serviceId, undefined, admin);
  }

  private async service(id: string) {
    const s = await this.db.selectFrom('services').select(['id', 'code', 'type', 'display_name']).where('id', '=', id).executeTakeFirst();
    if (!s) throw new NotFoundException('الخدمة غير موجودة');
    return s;
  }

  private async plan(id: string, admin: AdminPrincipal) {
    const p = await this.db.selectFrom('plans').selectAll().where('id', '=', id).executeTakeFirst();
    if (!p) throw new NotFoundException('الباقة غير موجودة');
    assertServiceScope(admin, p.service_id);
    return p;
  }
}
