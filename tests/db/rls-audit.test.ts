import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql } from '@/src/db/client';
import { recordTransaction } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const role = `wm_probe_${randomBytes(4).toString('hex')}`;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
});
afterAll(async () => {
  await db.sql.unsafe(`drop owned by ${role}`).catch(() => {});
  await db.sql.unsafe(`drop role if exists ${role}`);
});

describe('row level security', () => {
  it('is enabled on every wm_ table', async () => {
    const rows = await db.sql<{ relname: string; relrowsecurity: boolean }[]>`
      select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'wm\\_%'`;
    expect(rows.length).toBeGreaterThanOrEqual(9);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });

  it('a role without BYPASSRLS sees no rows even with SELECT granted', async () => {
    await db.sql.unsafe(`create role ${role} login password 'probe' nobypassrls`);
    await db.sql.unsafe(`grant select on all tables in schema public to ${role}`);
    const u = new URL(db.url);
    u.username = role;
    u.password = 'probe';
    const probe = createSql(u.toString(), { max: 1 });
    try {
      const [books] = await probe<{ n: number }[]>`select count(*)::int as n from wm_books`;
      const [accounts] = await probe<{ n: number }[]>`select count(*)::int as n from wm_accounts`;
      expect(books?.n).toBe(0);
      expect(accounts?.n).toBe(0);
    } finally {
      await probe.end();
    }
    const [owner] = await db.sql<{ n: number }[]>`select count(*)::int as n from wm_books`;
    expect(owner?.n).toBe(2);
  });
});

describe('audit log', () => {
  it('records every write with before/after', async () => {
    const { id } = await recordTransaction(db.sql, {
      bookId: fx.personal.id,
      occurredOn: '2026-12-01',
      description: 'audit me',
      source: 'test',
      postings: [
        { accountId: fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id, amount: '1000', commodity: 'VND' },
        { accountId: fx.acc('personal', 'Tài sản:Tiền:Techcombank').id, amount: '-1000', commodity: 'VND' },
      ],
    });
    const rows = await db.sql<{ table_name: string; action: string; after: { status?: string } | null }[]>`
      select table_name, action, after from wm_audit_log
      where (table_name = 'wm_transactions' and row_id = ${String(id)})
         or (table_name = 'wm_postings' and (after ->> 'transaction_id')::bigint = ${id})
      order by id`;
    expect(rows.map((r) => `${r.table_name}:${r.action}`)).toEqual([
      'wm_transactions:INSERT',
      'wm_postings:INSERT',
      'wm_postings:INSERT',
      'wm_transactions:UPDATE',
    ]);
    expect(rows[3]?.after?.status).toBe('posted');
  });

  it('is append-only', async () => {
    await rejectsWith(db.sql`update wm_audit_log set action = 'x'`, 'WM002');
    await rejectsWith(db.sql`delete from wm_audit_log`, 'WM002');
    await rejectsWith(db.sql`truncate wm_audit_log`, 'WM002');
  });
});
