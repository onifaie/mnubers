import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import type { DB } from './types';

// int8 as string (ids like telegram chat ids exceed 2^53 safely as strings), numeric as string (money).
types.setTypeParser(20, (v) => v);

export type Database = Kysely<DB>;

export function createDb(connectionString: string): Database {
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString, max: 10 }) }) });
}
