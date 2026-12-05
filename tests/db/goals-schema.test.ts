import { beforeAll, describe, expect, it } from 'vitest';
import { createSql } from '@/src/db/client';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { asRole } from '../helpers/urls';

const db = setupTestDb();
let fx: Fixture;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

describe('wm_goals', () => {
  it('wm_app inserts a net_worth goal with a currency', async () => {
    const [g] = await db.sql<{ id: number; archived: boolean }[]>`
      insert into wm_goals (name, metric, target, currency, due_on)
      values ('Tài sản ròng 2027', 'net_worth', '1000000000', 'VND', '2027-12-31') returning id, archived`;
    expect(g?.archived).toBe(false);
  });

  it('a savings_rate goal must not carry a currency, the other metrics must', async () => {
    await rejectsWith(
      db.sql`insert into wm_goals (name, metric, target, currency, due_on) values ('x', 'savings_rate', '0.3', 'VND', '2027-12-31')`,
      '23514',
    );
    await rejectsWith(
      db.sql`insert into wm_goals (name, metric, target, currency, due_on) values ('x', 'max_debt', '0', null, '2027-12-31')`,
      '23514',
    );
    await db.sql`insert into wm_goals (name, metric, target, due_on) values ('Tiết kiệm 30%', 'savings_rate', '0.3', '2027-12-31')`;
  });

  it('rejects an unknown metric and a negative target', async () => {
    await rejectsWith(
      db.sql`insert into wm_goals (name, metric, target, currency, due_on) values ('x', 'happiness', '1', 'VND', '2027-12-31')`,
      '23514',
    );
    await rejectsWith(
      db.sql`insert into wm_goals (name, metric, target, currency, due_on) values ('x', 'net_worth', '-1', 'VND', '2027-12-31')`,
      '23514',
    );
  });

  it('wm_app can update the editable columns but never delete', async () => {
    const [g] = await db.sql<{ id: number }[]>`
      insert into wm_goals (name, metric, target, currency, due_on)
      values ('Sửa', 'net_worth', '1', 'VND', '2027-12-31') returning id`;
    await db.sql`update wm_goals set archived = true, target = '2' where id = ${g!.id}`;
    await rejectsWith(db.sql`update wm_goals set created_on = '2020-01-01' where id = ${g!.id}`, '42501');
    await rejectsWith(db.sql`delete from wm_goals`, '42501');
  });

  it('wm_backup reads but cannot write', async () => {
    const backup = createSql(asRole(db.url, 'wm_backup'), { max: 1 });
    try {
      const [r] = await backup<{ n: number }[]>`select count(*)::int as n from wm_goals`;
      expect(r?.n).toBeGreaterThan(0);
      await rejectsWith(backup`insert into wm_forecast_assumptions (kind, annual_rate) values ('stock', '0.1')`, '42501');
    } finally {
      await backup.end();
    }
  });
});

describe('wm_forecast_assumptions', () => {
  it('inserts a kind once, updates only annual_rate, never deletes', async () => {
    await db.sql`insert into wm_forecast_assumptions (kind, annual_rate) values ('stock', '0.08')`;
    await rejectsWith(db.sql`insert into wm_forecast_assumptions (kind, annual_rate) values ('stock', '0.09')`, '23505');
    await rejectsWith(db.sql`insert into wm_forecast_assumptions (kind, annual_rate) values ('gold', '0.09')`, '23514');
    await db.sql`update wm_forecast_assumptions set annual_rate = '0.1' where kind = 'stock'`;
    await rejectsWith(db.sql`update wm_forecast_assumptions set kind = 'etf' where kind = 'stock'`, '42501');
    await rejectsWith(db.sql`delete from wm_forecast_assumptions`, '42501');
  });
});

describe('manual deposits', () => {
  const insert = (mode: string, maturesOn: string | null, rollover: string) => {
    const [a, b, c] = fx.accounts;
    return db.admin`
      insert into wm_deposits (account_id, receivable_account_id, payout_account_id, principal, currency, rate,
                               opened_on, matures_on, interest_mode, rollover)
      values (${a!.id}, ${b!.id}, ${c!.id}, '1000000', 'VND', '0.05', '2026-01-01', ${maturesOn},
              ${mode}::wm_interest_mode, ${rollover}::wm_rollover)`;
  };

  it('a manual deposit needs no maturity date', async () => {
    await insert('manual', null, 'none');
  });
  it('at_maturity without a maturity date is rejected', async () => {
    await rejectsWith(insert('at_maturity', null, 'none'), '23514');
  });
  it('manual with rollover is rejected', async () => {
    await rejectsWith(insert('manual', null, 'principal'), '23514');
  });
  it('a maturity date, when present, must follow the opening date', async () => {
    await rejectsWith(insert('manual', '2026-01-01', 'none'), '23514');
  });
});

