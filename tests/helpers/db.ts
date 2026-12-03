import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, inject } from 'vitest';
import { createSql, type Sql } from '@/src/db/client';
import { asRole, TEMPLATE_DB, withDatabase } from './urls';

export interface TestDb {
  /** wm_app, the runtime role: every ledger test goes through this connection. */
  readonly sql: Sql;
  /** wm_owner: migrations and seed only. */
  readonly owner: Sql;
  /** Superuser: catalog checks and fixtures the app may not create (e.g. a new commodity). */
  readonly admin: Sql;
  readonly url: string;
  readonly appUrl: string;
}

/**
 * A fresh database for this test file, cloned from the migrated + seeded template.
 * Usage: `const db = setupTestDb();` then `db.sql` (wm_app) inside tests.
 */
export function setupTestDb(): TestDb {
  const adminUrl = inject('adminUrl');
  const name = `wm_t_${randomBytes(6).toString('hex')}`;
  const url = withDatabase(adminUrl, name);
  const appUrl = asRole(url, 'wm_app');
  let conns: { sql: Sql; owner: Sql; admin: Sql } | undefined;

  beforeAll(async () => {
    const admin = createSql(adminUrl, { max: 1 });
    try {
      await admin.unsafe(`create database "${name}" template "${TEMPLATE_DB}"`);
    } finally {
      await admin.end();
    }
    conns = {
      sql: createSql(appUrl, { max: 4 }),
      owner: createSql(asRole(url, 'wm_owner'), { max: 1 }),
      admin: createSql(url, { max: 1 }),
    };
  });

  afterAll(async () => {
    if (conns) await Promise.all([conns.sql.end(), conns.owner.end(), conns.admin.end()]);
    const admin = createSql(adminUrl, { max: 1 });
    try {
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
    } finally {
      await admin.end();
    }
  });

  const get = (k: 'sql' | 'owner' | 'admin'): Sql => {
    if (!conns) throw new Error('test database not ready (use inside a test or hook)');
    return conns[k];
  };
  return {
    get sql() {
      return get('sql');
    },
    get owner() {
      return get('owner');
    },
    get admin() {
      return get('admin');
    },
    url,
    appUrl,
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
