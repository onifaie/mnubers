import {
  CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException, createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import type { Config } from '../config';
import { CONFIG, DB } from './tokens';
import type { Database } from '../db/db';

export const SESSION_COOKIE = 'admin_session';

export interface AdminPrincipal {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  serviceScope: string[] | null;
}

const PERMS = 'perms';
const PUBLIC = 'public';
/** Every listed permission is required. Owners hold '*'. */
export const Requires = (...perms: string[]) => SetMetadata(PERMS, perms);
export const Public = () => SetMetadata(PUBLIC, true);

export const CurrentAdmin = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().admin as AdminPrincipal);

export function can(admin: AdminPrincipal, perm: string) {
  return admin.permissions.includes('*') || admin.permissions.includes(perm);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(DB) private readonly db: Database,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<Request & { admin?: AdminPrincipal }>();
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) throw new UnauthorizedException('يلزم تسجيل الدخول');
    let sub: string;
    try {
      sub = (jwt.verify(token, this.cfg.JWT_SECRET, { algorithms: ['HS256'] }) as { sub: string }).sub;
    } catch {
      throw new UnauthorizedException('انتهت الجلسة');
    }
    // Re-read every request so a disabled admin or a role change takes effect at once.
    const row = await this.db
      .selectFrom('admin_users as a')
      .innerJoin('admin_roles as r', 'r.id', 'a.role_id')
      .select(['a.id', 'a.email', 'a.name', 'a.is_active', 'r.code as role', 'r.permissions', 'r.service_scope'])
      .where('a.id', '=', sub)
      .executeTakeFirst();
    if (!row || !row.is_active) throw new UnauthorizedException('الحساب غير نشط');
    const admin: AdminPrincipal = {
      id: row.id, email: row.email, name: row.name, role: row.role,
      permissions: row.permissions, serviceScope: row.service_scope,
    };
    req.admin = admin;
    const need = this.reflector.getAllAndOverride<string[]>(PERMS, targets) ?? [];
    if (!need.every((p) => can(admin, p))) throw new ForbiddenException('لا تملك صلاحية هذه العملية');
    return true;
  }
}

/** Throws when the admin's role is limited to some services and this one is not among them. */
export function assertServiceScope(admin: AdminPrincipal, serviceId: string) {
  if (admin.serviceScope && !admin.serviceScope.includes(serviceId)) {
    throw new ForbiddenException('لا تملك صلاحية على هذه الخدمة');
  }
}
