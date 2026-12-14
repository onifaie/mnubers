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
import { AccessService } from './modules/bot/access.service';
import { BotApi } from './modules/bot/bot-api.provider';
import { BotController } from './modules/bot/bot.controller';
import { BotService } from './modules/bot/bot.service';
import { AccountsController } from './modules/accounts/accounts.controller';
import { AccountsService } from './modules/accounts/accounts.service';
import { AdapterRegistry } from './modules/accounts/adapters/registry';
import { SecretsService } from './modules/settings/secrets.service';
import { SettingsController } from './modules/settings/settings.controller';
import { UsersController } from './modules/users/users.controller';
import { UsersService } from './modules/users/users.service';

@Module({
  controllers: [HealthController, AuthController, PlatformsController, PlansController, ProductsController, TelegramController, AuditController, SettingsController, UsersController, AccountsController, BotController],
  providers: [
    { provide: CONFIG, useFactory: config },
    { provide: DB, useFactory: (c: Config) => createDb(c.DATABASE_URL), inject: [CONFIG] },
    AuditService,
    SecretsService,
    UsersService,
    AdapterRegistry,
    AccountsService,
    BotApi,
    AccessService,
    BotService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
