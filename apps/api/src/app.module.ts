import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditService } from './common/audit';
import { AuthGuard } from './common/auth';
import { AllExceptionsFilter } from './common/errors';
import { CONFIG, DB } from './common/tokens';
import { config, type Config } from './config';
import { createDb } from './db/db';
import { AuthController } from './modules/auth/auth.controller';
import { AuditController } from './modules/catalog/audit.controller';
import { PlansController } from './modules/catalog/plans.controller';
import { PlatformsController } from './modules/catalog/platforms.controller';
import { ProductsController } from './modules/catalog/products.controller';
import { TelegramController } from './modules/catalog/telegram.controller';
import { HealthController } from './modules/health.controller';

@Module({
  controllers: [HealthController, AuthController, PlatformsController, PlansController, ProductsController, TelegramController, AuditController],
  providers: [
    { provide: CONFIG, useFactory: config },
    { provide: DB, useFactory: (c: Config) => createDb(c.DATABASE_URL), inject: [CONFIG] },
    AuditService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
