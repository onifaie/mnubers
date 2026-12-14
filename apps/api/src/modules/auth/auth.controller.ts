import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Public, SESSION_COOKIE } from '../../common/auth';
import { CONFIG, DB } from '../../common/tokens';
import { ZodPipe } from '../../common/zod';
import type { Config } from '../../config';
import type { Database } from '../../db/db';
import { AuditService } from '../../common/audit';

const Login = z.object({ email: z.string().email(), password: z.string().min(1).max(200) });
const SESSION_HOURS = 12;
// Verifying against a fixed hash when the email is unknown keeps response time the same.
let dummyHash: Promise<string> | undefined;
const getDummyHash = () => (dummyHash ??= argon2.hash('not-a-real-password'));

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(Login)) body: z.infer<typeof Login>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const row = await this.db
      .selectFrom('admin_users as a')
      .innerJoin('admin_roles as r', 'r.id', 'a.role_id')
      .select(['a.id', 'a.email', 'a.name', 'a.password_hash', 'a.is_active', 'r.code as role', 'r.permissions', 'r.service_scope'])
      .where('a.email', '=', body.email.toLowerCase())
      .executeTakeFirst();
    const ok = await argon2.verify(row?.password_hash ?? (await getDummyHash()), body.password).catch(() => false);
    if (!row || !ok || !row.is_active) throw new UnauthorizedException('البريد أو كلمة المرور غير صحيحة');

    const token = jwt.sign({ sub: row.id }, this.cfg.JWT_SECRET, { algorithm: 'HS256', expiresIn: `${SESSION_HOURS}h` });
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.cfg.NODE_ENV === 'production',
      maxAge: SESSION_HOURS * 3600_000,
      path: '/',
    });
    await this.db.updateTable('admin_users').set({ last_login_at: new Date() }).where('id', '=', row.id).execute();
    const admin: AdminPrincipal = { id: row.id, email: row.email, name: row.name, role: row.role, permissions: row.permissions, serviceScope: row.service_scope };
    await this.audit.log({ admin, action: 'admin.login', entityType: 'admin_user', entityId: row.id, req });
    return admin;
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @Get('me')
  me(@CurrentAdmin() admin: AdminPrincipal) {
    return admin;
  }
}
