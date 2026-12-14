import { BadRequestException, Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { sql } from 'kysely';
import type { Request } from 'express';
import { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires, assertServiceScope } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Database } from '../../db/db';
import { AccountsService } from './accounts.service';

const ListQ = z.object({
  status: z.enum(['provisioning', 'active', 'disabled', 'failed', 'manual_pending']).optional(),
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const Reason = z.object({ reason: z.string().trim().min(3, 'اذكر السبب').max(500) }).strict();
const CreateAcc = z.object({ user_id: z.string().uuid() }).strict();
const Complete = z.object({ external_account_id: z.string().trim().min(1).max(200).optional(), note: z.string().trim().max(500).optional() }).strict();
const TasksQ = z.object({ service_id: z.string().uuid().optional(), status: z.enum(['open', 'done']).default('open') });

@Controller()
export class AccountsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Accounts of one platform with their subscription dates. */
  @Get('platforms/:id/accounts')
  @Requires('accounts.read')
  async list(@Param('id', ParseUUIDPipe) serviceId: string, @Query(new ZodPipe(ListQ)) q: z.infer<typeof ListQ>, @CurrentAdmin() admin: AdminPrincipal) {
    assertServiceScope(admin, serviceId);
    let query = this.db.selectFrom('platform_accounts as a')
      .innerJoin('users as u', 'u.id', 'a.user_id')
      .leftJoin('subscriptions as s', (j) => j.onRef('s.user_id', '=', 'a.user_id').onRef('s.service_id', '=', 'a.service_id').on('s.status', 'in', ['active', 'suspended', 'pending']))
      .where('a.service_id', '=', serviceId);
    if (q.status) query = query.where('a.status', '=', q.status);
    if (q.q) {
      const like = `%${q.q.replace(/^@/, '').replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      query = query.where((eb) => eb.or([eb('a.username', 'ilike', like), eb('u.telegram_username', 'ilike', like), eb('u.telegram_user_id', '=', q.q!.replace(/\D/g, '') || '-1')]));
    }
    const [rows, counts] = await Promise.all([
      query.select(['a.id', 'a.username', 'a.status', 'a.access_until', 'a.external_account_id', 'a.last_error', 'a.created_at', 'a.updated_at',
        'u.id as user_id', 'u.telegram_user_id', 'u.telegram_username', 'u.first_name', 'u.last_name', 's.status as subscription_status', 's.starts_at', 's.ends_at'])
        .orderBy('a.created_at', 'desc').limit(q.limit).offset(q.offset).execute(),
      this.db.selectFrom('platform_accounts').select(['status', sql<number>`count(*)::int`.as('n')]).where('service_id', '=', serviceId).groupBy('status').execute(),
    ]);
    return { rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
  }

  /** One account with its operation history (creation, extensions, suspensions). */
  @Get('platform-accounts/:id')
  @Requires('accounts.read')
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal) {
    const acc = await this.accounts.get(id);
    assertServiceScope(admin, acc.service_id);
    const [tasks, history, credential] = await Promise.all([
      this.db.selectFrom('integration_tasks').select(['id', 'kind', 'status', 'payload', 'created_at', 'completed_at', 'note']).where('account_id', '=', id).orderBy('created_at', 'desc').execute(),
      this.db.selectFrom('audit_logs as l').leftJoin('admin_users as ad', 'ad.id', 'l.admin_user_id').select(['l.id', 'l.action', 'l.after', 'l.created_at', 'ad.name as admin_name'])
        .where('l.entity_type', '=', 'platform_account').where('l.entity_id', '=', id).orderBy('l.id', 'desc').execute(),
      this.db.selectFrom('platform_account_credentials').select(['expires_at', 'delivered_at', 'reveal_count'])
        .where('account_id', '=', id).where('purged_at', 'is', null).where('expires_at', '>', new Date()).orderBy('created_at', 'desc').executeTakeFirst(),
    ]);
    return { account: acc, tasks, history, temporary_password: credential ?? null };
  }

  /** Creates (or extends) the account now, with the end date of the customer's live subscription if any. */
  @Post('platforms/:id/accounts')
  @Requires('accounts.write')
  async create(@Param('id', ParseUUIDPipe) serviceId: string, @Body(new ZodPipe(CreateAcc)) b: z.infer<typeof CreateAcc>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, serviceId);
    const sub = await this.db.selectFrom('subscriptions').select('ends_at').where('user_id', '=', b.user_id).where('service_id', '=', serviceId).where('status', '=', 'active').executeTakeFirst();
    const r = await this.accounts.ensureAccount(b.user_id, serviceId, sub?.ends_at ?? null);
    await this.audit.log({ admin, action: 'account.ensure', entityType: 'platform_account', entityId: r.accountId, after: { outcome: r.outcome }, req });
    return r;
  }

  @Post('platform-accounts/:id/disable')
  @HttpCode(200)
  @Requires('accounts.write')
  async disable(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, (await this.accounts.get(id)).service_id);
    const r = await this.accounts.setStatus(id, 'disabled', b.reason);
    await this.audit.log({ admin, action: 'account.disable', entityType: 'platform_account', entityId: id, after: { ...b, outcome: r.outcome }, req });
    return r;
  }

  @Post('platform-accounts/:id/enable')
  @HttpCode(200)
  @Requires('accounts.write')
  async enable(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, (await this.accounts.get(id)).service_id);
    const r = await this.accounts.setStatus(id, 'active', b.reason);
    await this.audit.log({ admin, action: 'account.enable', entityType: 'platform_account', entityId: id, after: { ...b, outcome: r.outcome }, req });
    return r;
  }

  @Post('platform-accounts/:id/reset-password')
  @HttpCode(200)
  @Requires('accounts.write')
  async reset(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, (await this.accounts.get(id)).service_id);
    const r = await this.accounts.resetPassword(id);
    await this.audit.log({ admin, action: 'account.reset_password', entityType: 'platform_account', entityId: id, after: { outcome: r.outcome }, req });
    return { outcome: r.outcome };
  }

  /** Shows the temporary password to an admin who must type it into a manual platform. Logged every time. */
  @Post('platform-accounts/:id/reveal-password')
  @HttpCode(200)
  @Requires('credentials.reveal')
  async reveal(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    assertServiceScope(admin, (await this.accounts.get(id)).service_id);
    const c = await this.accounts.revealCredential(id);
    if (!c) throw new NotFoundException('لا توجد كلمة مرور مؤقتة صالحة. أعد تعيينها.');
    await this.audit.log({ admin, action: 'account.reveal_password', entityType: 'platform_account', entityId: id, req });
    return c;
  }

  // ---------- manual tasks ----------

  @Get('tasks')
  @Requires('tasks.read')
  tasks(@Query(new ZodPipe(TasksQ)) q: z.infer<typeof TasksQ>, @CurrentAdmin() admin: AdminPrincipal) {
    return this.db.selectFrom('integration_tasks as t')
      .leftJoin('services as s', 's.id', 't.service_id')
      .leftJoin('platform_accounts as a', 'a.id', 't.account_id')
      .leftJoin('users as u', 'u.id', 'a.user_id')
      .select(['t.id', 't.kind', 't.status', 't.payload', 't.created_at', 't.completed_at', 't.note', 't.account_id', 's.id as service_id', 's.display_name as service_name',
        'a.username', 'u.telegram_user_id', 'u.telegram_username', 'u.first_name'])
      .where('t.manual', '=', true)
      .where('t.status', q.status === 'open' ? '!=' : '=', 'done')
      .$if(!!q.service_id, (x) => x.where('t.service_id', '=', q.service_id!))
      .$if(!!admin.serviceScope, (x) => x.where('t.service_id', 'in', admin.serviceScope!))
      .orderBy('t.created_at', q.status === 'open' ? 'asc' : 'desc').limit(200).execute();
  }

  @Post('tasks/:id/complete')
  @HttpCode(200)
  @Requires('tasks.write')
  async complete(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(Complete)) b: z.infer<typeof Complete>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const t = await this.db.selectFrom('integration_tasks').select(['service_id']).where('id', '=', id).executeTakeFirst();
    if (!t) throw new NotFoundException('المهمة غير موجودة');
    if (t.service_id) assertServiceScope(admin, t.service_id);
    const r = await this.accounts.completeManualTask(id, admin.id, b.external_account_id, b.note);
    if (!r) throw new BadRequestException('تعذّر إكمال المهمة');
    await this.audit.log({ admin, action: 'task.complete', entityType: 'platform_account', entityId: r.account_id ?? undefined, after: { task: id, kind: r.kind, ...b }, req });
    return r;
  }
}
