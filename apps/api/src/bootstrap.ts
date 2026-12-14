import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { resolve } from 'node:path';
import { AppModule } from './app.module';
import { config } from './config';

export async function createApp() {
  const cfg = config();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: cfg.NODE_ENV === 'test' ? false : undefined });
  app.set('trust proxy', cfg.TRUST_PROXY_HOPS);
  app.use(helmet());
  app.use(cookieParser());
  app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60_000, limit: cfg.NODE_ENV === 'test' ? 1000 : 10, standardHeaders: true, legacyHeaders: false }));
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: true, legacyHeaders: false }));
  app.setGlobalPrefix('api');
  app.useStaticAssets(resolve(cfg.UPLOAD_DIR), { prefix: '/uploads', index: false, dotfiles: 'deny' });
  app.enableCors({ origin: cfg.ADMIN_ORIGIN, credentials: true });
  app.enableShutdownHooks();
  return app;
}
