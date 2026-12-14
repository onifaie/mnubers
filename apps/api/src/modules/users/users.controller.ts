import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Database } from '../../db/db';
import { UsersService } from './users.service';

const SearchQ = z.object({ q: z.string().max(100).default(''), limit: z.coerce.number().int().min(1).max(100).default(25), offset: z.coerce.number().int().min(0).default(0) });
const Reason = z.object({ reason: z.string().trim().min(3, 'اذكر السبب').max(500) }).strict();

@Controller('users')
export class UsersController {
  constructor(
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(DB) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get()
  @Requires('users.read')
  search(@Query(new ZodPipe(SearchQ)) q: z.infer<typeof SearchQ>) {
    return this.users.search(q.q, q.limit, q.offset);
  }

  @Get(':id')
  @Requires('users.read')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const p = await this.users.profile(id);
    if (!p) throw new NotFoundException('المستخدم غير موجود');
    return p;
  }

  /** Blocks the customer from the bot. Subscriptions are not touched: suspend them one by one if needed. */
  @Post(':id/block')
  @HttpCode(200)
  @Requires('users.write')
  async block(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const u = await this.db.updateTable('users').set({ status: 'blocked', blocked_reason: b.reason, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status']).executeTakeFirst();
    if (!u) throw new NotFoundException('المستخدم غير موجود');
    await this.audit.log({ admin, action: 'user.block', entityType: 'user', entityId: id, after: b, req });
    return u;
  }

  @Post(':id/unblock')
  @HttpCode(200)
  @Requires('users.write')
  async unblock(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const u = await this.db.updateTable('users').set({ status: 'active', blocked_reason: null, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status']).executeTakeFirst();
    if (!u) throw new NotFoundException('المستخدم غير موجود');
    await this.audit.log({ admin, action: 'user.unblock', entityType: 'user', entityId: id, req });
    return u;
  }
}
