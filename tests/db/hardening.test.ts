/**
 * Phase 1b: connected as wm_app, the runtime role, try everything someone holding the app's
 * DATABASE_URL might try. Postgres must refuse each one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { recordTransaction } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let posted: number;
let cash: number;
let tcb: number;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  posted = (
    await recordTransaction(db.sql, {
      bookId: fx.personal.id,
      occurredOn: '2026-12-01',
      description: 'Rút tiền mặt',
      source: 'test',
      postings: [
        { accountId: cash, amount: '5000000', commodity: 'VND' },
        { accountId: tcb, amount: '-5000000', commodity: 'VND' },
      ],
    })
  ).id;
});

/** Each statement must fail with 42501 (insufficient privilege / must be owner). */
async function refused(statements: string[]): Promise<void> {
  const accepted: string[] = [];
  for (const stmt of statements) {
    try {
      await rejectsWith(db.sql.unsafe(stmt), '42501');
    } catch (e) {
      accepted.push(`${stmt}\n    → ${(e as Error).message}`);
    }
  }
  expect(accepted).toEqual([]);
}

const LEDGER_TABLES = ['wm_postings', 'wm_transactions', 'wm_audit_log', 'wm_accounts', 'wm_balance_assertions'];
const ALL_TABLES = [...LEDGER_TABLES, 'wm_books', 'wm_commodities', 'wm_prices'];

describe('wm_app cannot switch the guards off', () => {
  it('cannot disable triggers', async () => {
    await refused([
      'alter table wm_postings disable trigger wm_postings_guard',
      'alter table wm_postings disable trigger all',
      'alter table wm_transactions disable trigger wm_transactions_guard',
      'alter table wm_postings disable trigger wm_postings_balanced',
      'alter table wm_audit_log disable trigger user',
    ]);
  });

  it('cannot drop triggers', async () => {
    await refused([
      'drop trigger wm_postings_guard on wm_postings',
      'drop trigger wm_postings_balanced on wm_postings',
      'drop trigger wm_transactions_guard on wm_transactions',
    ]);
  });

  it('cannot replace or drop the trigger functions', async () => {
    const noop = (name: string) =>
      `create or replace function public.${name}() returns trigger language plpgsql as $$ begin return new; end $$`;
    await refused([
      noop('wm_guard_posting'),
      noop('wm_guard_transaction'),
      noop('wm_check_balanced'),
      noop('wm_audit_append_only'),
      'drop function public.wm_guard_posting() cascade',
      'alter function public.wm_guard_posting() owner to wm_app',
    ]);
  });

  it('cannot turn row level security off or rewrite policies', async () => {
    await refused([
      'alter table wm_transactions no force row level security',
      'alter table wm_transactions disable row level security',
      'drop policy wm_app_update_draft on wm_transactions',
      'create policy wm_app_all on wm_postings for all to wm_app using (true)',
    ]);
  });

  it('cannot change schema or create objects', async () => {
    await refused([
      'create table public.wm_evil (id int)',
      'alter table wm_postings drop constraint wm_postings_amount_nonzero_chk',
      'alter table wm_postings add column x int',
      'drop table wm_postings cascade',
    ]);
  });
});

describe('wm_app cannot change or remove what is recorded', () => {
  it('cannot UPDATE or DELETE postings of a posted entry', async () => {
    await refused([
      `update wm_postings set amount = 1 where transaction_id = ${posted}`,
      `delete from wm_postings where transaction_id = ${posted}`,
    ]);
  });

  it('cannot UPDATE or DELETE posted transactions', async () => {
    await refused([
      `update wm_transactions set description = 'sửa' where id = ${posted}`,
      `update wm_transactions set occurred_on = '2020-01-01' where id = ${posted}`,
      `delete from wm_transactions where id = ${posted}`,
    ]);
    // Status is the one column wm_app may set. The UPDATE policy only reaches drafts, so a
    // posted entry is invisible to the update: zero rows, nothing changed.
    const r = await db.sql`update wm_transactions set status = 'draft' where id = ${posted}`;
    expect(r.count).toBe(0);
    const [t] = await db.sql<{ status: string }[]>`select status from wm_transactions where id = ${posted}`;
    expect(t?.status).toBe('posted');
  });

  it('cannot UPDATE or DELETE the audit log', async () => {
    await refused(['update wm_audit_log set action = $$x$$', 'delete from wm_audit_log']);
  });

  it('cannot DELETE from or TRUNCATE any table', async () => {
    await refused(ALL_TABLES.flatMap((t) => [`delete from ${t}`, `truncate ${t} cascade`]));
  });

  it('cannot write reference data', async () => {
    await refused([
      // wm_app creates instruments (phase 3a) but cannot change what an existing one is.
      `update wm_commodities set decimals = 4 where code = 'VND'`,
      `update wm_commodities set kind = 'stock' where code = 'USD'`,
      `update wm_commodities set coupon_rate = 1`,
      `delete from wm_commodities where code = 'USD'`,
      `update wm_books set name = 'x'`,
      `update wm_accounts set is_placeholder = true`,
    ]);
  });

  it('cannot shadow wm_transactions with a temp table to fool the guards', async () => {
    // Without schema-qualified names and a pinned search_path, the guard would read pg_temp first
    // and believe the posted entry was a draft, letting an extra line in.
    await expect(
      db.sql.begin(async (tx) => {
        await tx.unsafe(`create temp table wm_transactions (id bigint, status text) on commit drop`);
        await tx.unsafe(`insert into wm_transactions values (${posted}, 'draft')`);
        await tx.unsafe(`set local search_path = pg_temp, public`);
        await tx`insert into wm_postings (transaction_id, line_no, account_id, amount, commodity)
                 values (${posted}, 9, ${cash}, 1, 'VND')`;
      }),
    ).rejects.toMatchObject({ code: 'WM002' });
    const [r] = await db.sql<{ n: number; total: string }[]>`
      select count(*)::int as n, sum(amount)::text as total from wm_postings where transaction_id = ${posted}`;
    expect(r).toEqual({ n: 2, total: '0.00000000' });
  });
});

describe('wm_app cannot become another role', () => {
  it('cannot SET ROLE or SET SESSION AUTHORIZATION', async () => {
    await refused([
      'set role wm_owner',
      'set role wm_backup',
      'set session authorization wm_owner',
    ]);
  });

  it('cannot grant itself membership', async () => {
    await refused(['grant wm_owner to wm_app', 'grant wm_backup to wm_app']);
  });
});

describe('the second layer holds even without the triggers', () => {
  it('the UPDATE policy only reaches drafts', async () => {
    // A superuser disables the guard inside a rolled-back transaction, then acts as wm_app.
    const rollback = new Error('rollback');
    let count: number | undefined;
    await db.admin
      .begin(async (tx) => {
        await tx.unsafe('alter table wm_transactions disable trigger wm_transactions_guard');
        await tx.unsafe('set local role wm_app');
        const r = await tx`update wm_transactions set status = 'draft' where id = ${posted}`;
        count = r.count;
        throw rollback;
      })
      .catch((e: unknown) => {
        if (e !== rollback) throw e;
      });
    expect(count).toBe(0);
  });
});
