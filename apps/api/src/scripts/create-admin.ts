/**
 * Creates or resets an admin account.
 *   ADMIN_EMAIL=... ADMIN_NAME=... ADMIN_PASSWORD=... [ADMIN_ROLE=owner] npm run seed:admin
 */
import argon2 from 'argon2';
import { createDb } from '../db/db';

async function main() {
  const { DATABASE_URL, ADMIN_EMAIL, ADMIN_NAME, ADMIN_PASSWORD, ADMIN_ROLE = 'owner' } = process.env;
  if (!DATABASE_URL || !ADMIN_EMAIL || !ADMIN_NAME || !ADMIN_PASSWORD) throw new Error('DATABASE_URL, ADMIN_EMAIL, ADMIN_NAME, ADMIN_PASSWORD are required');
  if (ADMIN_PASSWORD.length < 12) throw new Error('Password must be at least 12 characters');
  const db = createDb(DATABASE_URL);
  const role = await db.selectFrom('admin_roles').select('id').where('code', '=', ADMIN_ROLE).executeTakeFirstOrThrow();
  const password_hash = await argon2.hash(ADMIN_PASSWORD, { type: argon2.argon2id });
  await db.insertInto('admin_users').values({ email: ADMIN_EMAIL.toLowerCase(), name: ADMIN_NAME, password_hash, role_id: role.id })
    .onConflict((oc) => oc.column('email').doUpdateSet({ password_hash, name: ADMIN_NAME, role_id: role.id, is_active: true }))
    .execute();
  console.log(`Admin ${ADMIN_EMAIL} ready (${ADMIN_ROLE}).`);
  await db.destroy();
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
