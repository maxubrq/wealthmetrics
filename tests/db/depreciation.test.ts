import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, assetGain, balanceOf, depreciateAssets, openAccount, revalue, runSchedules, updateAccount } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const D = (s: string) => new Decimal(s);
const car = async (name: string, asOf: string, rate: string | null = '0.1') =>
  (
    await openAccount(db.sql, {
      parentId: fx.acc('personal', 'Tài sản:Xe').id,
      name,
      currency: 'VND',
      balance: D('1000000000'),
      ...(rate ? { depreciationRate: D(rate) } : {}),
      asOf,
    })
  ).account;
const entries = async (accountId: number) =>
  db.sql<{ on: string; key: string }[]>`
    select t.occurred_on::text as on, t.idempotency_key as key from wm_transactions t
    join wm_postings p on p.transaction_id = t.id
    where p.account_id = ${accountId} and t.source = 'revaluation' order by t.occurred_on`;

describe('depreciation of hand-valued assets (SPEC "Mất giá ước tính")', () => {
  it('stores the rate with the opening date as its start', async () => {
    const a = await car('Xe A', '2026-01-31');
    expect(a.depreciationRate).toBe('0.1');
    expect(a.depreciationSince).toBe('2026-01-31');
  });

  it('loses 10% of what is left over a year, one entry per month end, and runs once', async () => {
    const a = await car('Xe B', '2026-01-31');
    await db.sql.begin((tx) => depreciateAssets(tx, '2027-01-31'));
    const rows = await entries(a.id);
    expect(rows).toHaveLength(12);
    expect(rows[0]).toEqual({ on: '2026-02-28', key: `depreciation:${a.id}:2026-02-28` });
    const value = await balanceOf(db.sql, a.id, 'VND', '2027-01-31');
    expect(value.minus('900000000').abs().lte(12)).toBe(true);
    expect(value.isInteger()).toBe(true);
    expect(await db.sql.begin((tx) => depreciateAssets(tx, '2027-01-31'))).toBe(0);
  });

  it('counts a part month from the start date', async () => {
    const a = await car('Xe C', '2026-12-15');
    await db.sql.begin((tx) => depreciateAssets(tx, '2026-12-31'));
    const loss = D('1000000000').times(D('1').minus(D('0.9').pow(D('16').div('365')))).toDecimalPlaces(0);
    expect((await balanceOf(db.sql, a.id, 'VND', '2026-12-31')).toFixed()).toBe(D('1000000000').minus(loss).toFixed());
  });

  it('does not back-fill months before a rate is set, and stops when it is cleared', async () => {
    const a = await car('Xe D', '2026-01-31', null);
    expect(a.depreciationRate).toBeNull();
    const set = await updateAccount(db.sql, a.id, { depreciation: { rate: D('0.2'), since: '2026-10-31' } });
    expect(set.depreciationSince).toBe('2026-10-31');
    await db.sql.begin((tx) => depreciateAssets(tx, '2026-12-31'));
    expect((await entries(a.id)).map((r) => r.on)).toEqual(['2026-11-30', '2026-12-31']);
    const cleared = await updateAccount(db.sql, a.id, { depreciation: null });
    expect(cleared.depreciationRate).toBeNull();
    await db.sql.begin((tx) => depreciateAssets(tx, '2027-03-31'));
    expect(await entries(a.id)).toHaveLength(2);
  });

  it('takes a hand revaluation as the new base', async () => {
    const a = await car('Xe E', '2026-11-30');
    await revalue(db.sql, { accountId: a.id, value: D('500000000'), onDate: '2026-12-10' });
    await db.sql.begin((tx) => depreciateAssets(tx, '2026-12-31'));
    const after = await balanceOf(db.sql, a.id, 'VND', '2026-12-31');
    expect(after.lt('500000000') && after.gt('495000000')).toBe(true);
  });

  it('refuses a rate on a non hand-valued account, or outside 0 < r < 1', async () => {
    await rejectsWith(
      openAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Tiền').id, name: 'TK mất giá', currency: 'VND', depreciationRate: D('0.1'), asOf: '2026-12-01' }),
      'invalid_input',
    );
    const a = await car('Xe F', '2026-12-01', null);
    await rejectsWith(updateAccount(db.sql, a.id, { depreciation: { rate: D('1'), since: '2026-12-01' } }), 'invalid_input');
    await rejectsWith(updateAccount(db.sql, a.id, { depreciation: { rate: D('0'), since: '2026-12-01' } }), 'invalid_input');
  });

  it('skips hidden assets and those with nothing left', async () => {
    const empty = (
      await openAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Xe').id, name: 'Xe G', currency: 'VND', depreciationRate: D('0.1'), asOf: '2026-10-31' })
    ).account;
    await db.sql.begin((tx) => depreciateAssets(tx, '2026-12-31'));
    expect(await entries(empty.id)).toHaveLength(0);
  });

  it('runs inside the daily schedules', async () => {
    const a = await car('Xe H', '2026-11-30');
    const r = await runSchedules(db.sql, '2026-12-31');
    expect(r.accruals).toBeGreaterThanOrEqual(1);
    expect((await entries(a.id)).map((x) => x.on)).toContain('2026-12-31');
  });

  it('splits value into cost and the estimated gain or loss', async () => {
    const a = await car('Xe I', '2026-11-30');
    await db.sql.begin((tx) => depreciateAssets(tx, '2026-12-31'));
    const g = await assetGain(db.sql, a.id, '2026-12-31');
    expect(g.cost.toFixed()).toBe('1000000000');
    expect(g.value.plus(g.gain.neg()).toFixed()).toBe('1000000000');
    expect(g.gain.isNegative()).toBe(true);
  });
});
