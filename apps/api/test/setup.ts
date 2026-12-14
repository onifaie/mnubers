import type { INestApplication } from '@nestjs/common';
import argon2 from 'argon2';
import { Client } from 'pg';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5499/mnubers_test';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DB;
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.UPLOAD_DIR = mkdtempSync(join(tmpdir(), 'uploads-'));

export async function resetDb() {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  const { migrate } = await import('../src/db/migrate');
  await migrate(TEST_DB);
}

export async function sqlq<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

export async function addAdmin(email: string, role: string, password = 'correct-horse-battery') {
  const hash = await argon2.hash(password, { type: argon2.argon2id });
  await sqlq(`INSERT INTO admin_users (email, name, password_hash, role_id) SELECT $1::citext, $1::text, $2, id FROM admin_roles WHERE code = $3`, [email, hash, role]);
}

export async function startApp(): Promise<INestApplication> {
  const { createApp } = await import('../src/bootstrap');
  const app = await createApp();
  await app.init();
  return app;
}

/** Logged-in supertest agent (keeps the session cookie). */
export async function login(app: INestApplication, email: string, password = 'correct-horse-battery') {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post('/api/auth/login').send({ email, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.body)}`);
  return agent;
}
