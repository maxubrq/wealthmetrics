import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql } from '@/src/db/client';
import { recordTransaction } from '@/src/ledger';
import { catalogProblems } from '@/src/db/catalog';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { asRole } from '../helpers/urls';

const db = setupTestDb();
let fx: Fixture;
const role = `wm_probe_${randomBytes(4).toString('hex')}`;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
});
afterAll(async () => {
  await db.admin.unsafe(`drop owned by ${role}`).catch(() => {});
  await db.admin.unsafe(`drop role if exists ${role}`);
});

/** Run `fn` on the admin connection inside a transaction that is always rolled back. */
async function inRollback(fn: (tx: typeof db.admin) => Promise<void>): Promise<void> {
  const rollback = new Error('rollback');
  await db.admin
    .begin(async (tx) => {
      await fn(tx as unknown as typeof db.admin);
      throw rollback;
    })
    .catch((e: unknown) => {
      if (e !== rollback) throw e;
    });
}

describe('roles, grants and row level security (CLAUDE.md rule 7)', () => {
  it('the catalog has no problem', async () => {
    expect(await catalogProblems(db.admin)).toEqual([]);
  });

  it('covers all twenty-three wm_ tables', async () => {
    const [r] = await db.admin<{ n: number }[]>`
      select count(*)::int as n from pg_tables where schemaname = 'public' and tablename like 'wm\\_%'`;
    expect(r?.n).toBe(23);
  });

  it('flags a new wm_ table created without RLS, policy or grant', async () => {
    await inRollback(async (tx) => {
      await tx.unsafe(`create table public.wm_probe (id int)`);
      await tx.unsafe(`alter table public.wm_probe owner to wm_owner`);
      expect(await catalogProblems(tx)).toEqual([
        'wm_probe: row level security not enabled',
        'wm_probe: row level security not forced',
        'wm_probe: no SELECT grant for wm_app',
        'wm_probe: no policy for wm_app',
        'wm_probe: no SELECT grant for wm_backup',
        'wm_probe: no SELECT policy for wm_backup',
      ]);
    });
  });

  it('flags a sequence that wm_backup cannot read (pg_dump reads every sequence)', async () => {
    await inRollback(async (tx) => {
      await tx.unsafe(`create sequence public.wm_probe_seq`);
      await tx.unsafe(`alter sequence public.wm_probe_seq owner to wm_owner`);
      await tx.unsafe(`revoke all on sequence public.wm_probe_seq from public`);
      expect(await catalogProblems(tx)).toEqual(['wm_probe_seq: no SELECT grant for wm_backup']);
    });
  });

  it('flags a table with RLS but no policy, a DELETE grant, a policy for PUBLIC and an unpinned function', async () => {
    await inRollback(async (tx) => {
      await tx.unsafe(`create table public.wm_probe (id int)`);
      await tx.unsafe(`alter table public.wm_probe owner to wm_owner`);
      await tx.unsafe(`alter table public.wm_probe enable row level security`);
      await tx.unsafe(`alter table public.wm_probe force row level security`);
      await tx.unsafe(`grant select, delete on public.wm_probe to wm_app, wm_backup`);
      await tx.unsafe(`create policy open on public.wm_probe for select using (true)`);
      await tx.unsafe(`create function public.wm_probe_fn() returns int language sql as 'select 1'`);
      await tx.unsafe(`alter function public.wm_probe_fn() owner to wm_owner`);
      const problems = await catalogProblems(tx);
      expect(problems).toContain('wm_probe: no policy for wm_app');
      expect(problems).toContain('wm_probe: policy open (r) opens to PUBLIC');
      expect(problems).toContain('wm_probe: wm_app has DELETE');
      expect(problems).toContain('wm_probe: wm_backup has DELETE');
      expect(problems).toContain('wm_probe_fn(): search_path not pinned (none)');
      expect(problems).toContain('wm_probe_fn(): EXECUTE granted to PUBLIC');
    });
  });

  it('a role with SELECT but no policy sees no rows', async () => {
    await db.admin.unsafe(`create role ${role} login password 'probe' nobypassrls`);
    await db.admin.unsafe(`grant usage on schema public to ${role}`);
    await db.admin.unsafe(`grant select on all tables in schema public to ${role}`);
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
  });

  it('even the owner sees no rows (FORCE), while wm_app and wm_backup do', async () => {
    const count = async (sql: typeof db.sql) =>
      (await sql<{ n: number }[]>`select count(*)::int as n from wm_books`)[0]?.n;
    expect(await count(db.owner)).toBe(0);
    expect(await count(db.sql)).toBe(2);
    const backup = createSql(asRole(db.url, 'wm_backup'), { max: 1 });
    try {
      expect(await count(backup)).toBe(2);
      await rejectsWith(backup`insert into wm_books (code, name, base_currency) values ('x', 'x', 'VND')`, '42501');
    } finally {
      await backup.end();
    }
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

  it('is append-only: wm_app lacks the privilege, and the triggers refuse even a superuser', async () => {
    await rejectsWith(db.sql`update wm_audit_log set action = 'x'`, '42501');
    await rejectsWith(db.sql`delete from wm_audit_log`, '42501');
    await rejectsWith(db.sql`truncate wm_audit_log`, '42501');
    await rejectsWith(db.admin`update wm_audit_log set action = 'x'`, 'WM002');
    await rejectsWith(db.admin`delete from wm_audit_log`, 'WM002');
    await rejectsWith(db.admin`truncate wm_audit_log`, 'WM002');
  });
});
