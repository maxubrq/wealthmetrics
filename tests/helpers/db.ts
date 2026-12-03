import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, inject } from 'vitest';
import { createSql, type Sql } from '@/src/db/client';
import { TEMPLATE_DB, withDatabase } from './urls';

/**
 * A fresh database for this test file, cloned from the migrated + seeded template.
 * Usage: `const db = setupTestDb();` then `db.sql` inside tests.
 */
export function setupTestDb(): { readonly sql: Sql; readonly url: string } {
  const adminUrl = inject('adminUrl');
  const name = `wm_t_${randomBytes(6).toString('hex')}`;
  const url = withDatabase(adminUrl, name);
  let sql: Sql | undefined;

  beforeAll(async () => {
    const admin = createSql(adminUrl, { max: 1 });
    try {
      await admin.unsafe(`create database "${name}" template "${TEMPLATE_DB}"`);
    } finally {
      await admin.end();
    }
    sql = createSql(url, { max: 4 });
  });

  afterAll(async () => {
    await sql?.end();
    const admin = createSql(adminUrl, { max: 1 });
    try {
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
    } finally {
      await admin.end();
    }
  });

  return {
    get sql() {
      if (!sql) throw new Error('test database not ready (use inside a test or hook)');
      return sql;
    },
    url,
  };
}

/** Expect a promise to reject with a Postgres error of the given SQLSTATE (or LedgerError code). */
export async function rejectsWith(p: Promise<unknown>, code: string): Promise<Error> {
  try {
    await p;
  } catch (e) {
    const got =
      typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined;
    if (got !== code) throw new Error(`expected error code ${code}, got ${got ?? 'none'}: ${String(e)}`);
    return e as Error;
  }
  throw new Error(`expected rejection with ${code}, but it resolved`);
}
