import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AdminPrincipal, CurrentAdmin, Requires } from '../../common/auth';
import { AuditService } from '../../common/audit';
import { DB } from '../../common/tokens';
import type { Database } from '../../db/db';
import { SECRET_DEFS, SETTING_DEFS, type SecretKey, type SettingKey } from './definitions';
import { SecretsService } from './secrets.service';

const ValueBody = z.object({ value: z.unknown() });

@Controller('settings')
export class SettingsController {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(SecretsService) private readonly secrets: SecretsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Which keys are set (never their values). */
  @Get('integrations')
  @Requires('settings.read')
  integrations() {
    return this.secrets.status();
  }

  @Put('integrations/:key')
  @Requires('settings.secrets')
  async setSecret(@Param('key') key: string, @Body() body: unknown, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const def = secretDef(key);
    const value = ValueBody.safeParse(body).data?.value;
    if (typeof value !== 'string' || !def.pattern.test(value.trim())) {
      throw new BadRequestException({ message: 'قيمة غير صالحة', errors: [{ path: 'value', message: `الصيغة غير صحيحة. ${def.hint}` }] });
    }
    await this.secrets.set(def.key, value.trim(), admin.id);
    await this.audit.log({ admin, action: 'settings.secret.set', entityType: 'integration_secret', entityId: def.key, req });
    return (await this.secrets.status()).find((s) => s.key === def.key);
  }

  /** Generates a random value server-side for secrets we define ourselves (e.g. the Telegram webhook secret). */
  @Post('integrations/:key/generate')
  @HttpCode(200)
  @Requires('settings.secrets')
  async generate(@Param('key') key: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const def = secretDef(key);
    if (!def.generate) throw new BadRequestException('هذا المفتاح يُنسخ من الجهة المصدِرة ولا يُولَّد');
    await this.secrets.set(def.key, SecretsService.generate(), admin.id);
    await this.audit.log({ admin, action: 'settings.secret.generate', entityType: 'integration_secret', entityId: def.key, req });
    return (await this.secrets.status()).find((s) => s.key === def.key);
  }

  @Delete('integrations/:key')
  @HttpCode(204)
  @Requires('settings.secrets')
  async clearSecret(@Param('key') key: string, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    const def = secretDef(key);
    await this.secrets.clear(def.key);
    await this.audit.log({ admin, action: 'settings.secret.clear', entityType: 'integration_secret', entityId: def.key, req });
  }

  @Get()
  @Requires('settings.read')
  async list() {
    const rows = await this.db.selectFrom('system_settings').select(['key', 'value', 'updated_at']).where('key', 'in', Object.keys(SETTING_DEFS)).execute();
    return Object.entries(SETTING_DEFS).map(([key, d]) => {
      const r = rows.find((x) => x.key === key);
      return { key, label: d.label, value: r?.value ?? null, updated_at: r?.updated_at ?? null };
    });
  }

  @Put(':key')
  @Requires('settings.write')
  async set(@Param('key') key: string, @Body() body: unknown, @CurrentAdmin() admin: AdminPrincipal, @Req() req: Request) {
    if (!(key in SETTING_DEFS)) throw new NotFoundException('إعداد غير معروف');
    const def = SETTING_DEFS[key as SettingKey];
    const parsed = def.schema.safeParse(ValueBody.safeParse(body).data?.value);
    if (!parsed.success) throw new BadRequestException({ message: 'قيمة غير صالحة', errors: parsed.error.issues.map((i) => ({ path: 'value', message: i.message })) });
    const before = await this.db.selectFrom('system_settings').select('value').where('key', '=', key).executeTakeFirst();
    const value = JSON.stringify(parsed.data);
    await this.db.insertInto('system_settings').values({ key, value, updated_by: admin.id })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value, updated_by: admin.id, updated_at: new Date() })).execute();
    await this.audit.log({ admin, action: 'settings.update', entityType: 'setting', entityId: key, before: before?.value, after: parsed.data, req });
    return { key, value: parsed.data };
  }
}

function secretDef(key: string) {
  const def = SECRET_DEFS.find((d) => d.key === key);
  if (!def) throw new NotFoundException('مفتاح غير معروف');
  return def as (typeof SECRET_DEFS)[number] & { key: SecretKey };
}
