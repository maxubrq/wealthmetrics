import { beforeAll, describe, expect, it } from 'vitest';
import {
  balanceOf,
  closeDepositEarly,
  closeManualDeposit,
  createDeposit,
  Decimal,
  DEPOSIT_FEE_ACCOUNT,
  DEPOSIT_INCOME,
  depositYield,
  getDeposit,
  LedgerError,
  listProposals,
  recordDepositInterest,
  recordTransaction,
  reverseTransaction,
  runSchedules,
  setOpeningBalance,
} from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
const d = (s: string) => new Decimal(s);
const bal = async (id: number, asOf = '2027-12-31') => (await balanceOf(db.sql, id, 'VND', asOf)).toFixed();
const rejects = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'invalid_input' });

let dep: { depositId: number; accountId: number };
let feb: number;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('1000000000'), asOf: '2025-12-31' });
  dep = await createDeposit(db.sql, {
    name: 'Linh hoạt', currency: 'VND', principal: d('100000000'), openedOn: '2026-01-01', interestMode: 'manual',
    payoutAccountId: tcb, funding: 'opening',
  });
});

describe('manual-interest deposits', () => {
  it('opens without maturity or rate, and the cron books and proposes nothing for it', async () => {
    const x = await getDeposit(db.sql, dep.depositId);
    expect(x.maturesOn).toBeNull();
    expect(x.interestMode).toBe('manual');
    expect(x.rate.toFixed()).toBe('0');
    const r = await runSchedules(db.sql, '2026-03-31');
    expect(r).toEqual({ accruals: 0, proposals: 0 });
    expect((await listProposals(db.sql)).filter((p) => p.description.includes('Linh hoạt'))).toHaveLength(0);
  });

  it('records interest into the deposit: balanced, fee line only when > 0, idempotent', async () => {
    const input = { depositId: dep.depositId, onDate: '2026-01-31', gross: d('500000'), tax: d('50000'), idempotencyKey: 'k1' };
    const r = await recordDepositInterest(db.sql, input);
    expect(r.created).toBe(true);
    expect(await bal(dep.accountId)).toBe('100450000');
    expect(await bal(fx.acc('personal', DEPOSIT_INCOME).id)).toBe('-500000');
    expect(await bal(fx.acc('personal', DEPOSIT_FEE_ACCOUNT).id)).toBe('50000');
    const again = await recordDepositInterest(db.sql, input);
    expect(again).toEqual({ id: r.id, created: false });
    const lines = await db.sql`select count(*)::int as n from wm_postings where transaction_id = ${r.id}`;
    expect(lines[0]?.n).toBe(3);
  });

  it('computes net yield over the day-weighted balance, and ignores reversed entries', async () => {
    await recordTransaction(db.sql, {
      occurredOn: '2026-02-01', description: 'Rút bớt', source: 'manual',
      postings: [{ accountId: dep.accountId, amount: '-50000000', commodity: 'VND' }, { accountId: tcb, amount: '50000000', commodity: 'VND' }],
    });
    const r = await recordDepositInterest(db.sql, { depositId: dep.depositId, onDate: '2026-02-28', gross: d('200000'), into: 'payout', idempotencyKey: 'k2' });
    feb = r.id;
    const y = await depositYield(db.sql, dep.depositId, '2026-02-28');
    expect(y.gross.toFixed()).toBe('700000');
    expect(y.feesAndTax.toFixed()).toBe('50000');
    expect(y.net.toFixed()).toBe('650000');
    expect(y.days).toBe(58);
    const avg = d('100000000').times(30).plus(d('100450000')).plus(d('50450000').times(27)).div(58);
    expect(y.averageBalance.toFixed(6)).toBe(avg.toFixed(6));
    expect(y.annualNetRate?.toFixed(10)).toBe(d('650000').div(avg).times(365).div(58).toFixed(10));

    await reverseTransaction(db.sql, feb);
    const after = await depositYield(db.sql, dep.depositId, '2026-02-28');
    expect(after.gross.toFixed()).toBe('500000');
    expect(after.net.toFixed()).toBe('450000');
  });

  it('has no rate before any interest is recorded', async () => {
    const x = await createDeposit(db.sql, { name: 'Mới', currency: 'VND', principal: d('1000000'), openedOn: '2026-01-01', interestMode: 'manual', payoutAccountId: tcb, funding: 'opening' });
    const y = await depositYield(db.sql, x.depositId, '2026-01-10');
    expect(y.annualNetRate).toBeNull();
    expect(y.days).toBe(9);
  });

  it('rejects bad interest: fees above gross, non-manual deposit, non-positive gross', async () => {
    await rejects(recordDepositInterest(db.sql, { depositId: dep.depositId, onDate: '2026-03-01', gross: d('100'), fee: d('60'), tax: d('50'), idempotencyKey: 'bad1' }));
    await rejects(recordDepositInterest(db.sql, { depositId: dep.depositId, onDate: '2026-03-01', gross: d('0'), idempotencyKey: 'bad2' }));
    const fixed = await createDeposit(db.sql, { name: 'Cố định', currency: 'VND', principal: d('1000000'), rate: d('0.05'), openedOn: '2026-01-01', termMonths: 6, payoutAccountId: tcb, funding: 'opening' });
    await rejects(recordDepositInterest(db.sql, { depositId: fixed.depositId, onDate: '2026-03-01', gross: d('100'), idempotencyKey: 'bad3' }));
    await expect(createDeposit(db.sql, { name: 'Tái tục tay', currency: 'VND', principal: d('1'), openedOn: '2026-01-01', interestMode: 'manual', rollover: 'principal', payoutAccountId: tcb, funding: 'opening' })).rejects.toBeInstanceOf(LedgerError);
  });

  it('requires a rate for fixed deposits; an explicit 0 is allowed', async () => {
    const base = { name: 'Thiếu lãi', currency: 'VND', principal: d('1000000'), openedOn: '2026-01-01', termMonths: 6, payoutAccountId: tcb, funding: 'opening' as const };
    await rejects(createDeposit(db.sql, base));
    await expect(createDeposit(db.sql, { ...base, name: 'Lãi 0', rate: d('0') })).resolves.toBeDefined();
  });

  it('closes only at zero balance, as early', async () => {
    await rejects(closeManualDeposit(db.sql, { depositId: dep.depositId, onDate: '2026-03-10' }));
    await recordTransaction(db.sql, {
      occurredOn: '2026-03-10', description: 'Rút hết', source: 'manual',
      postings: [{ accountId: dep.accountId, amount: '-50450000', commodity: 'VND' }, { accountId: tcb, amount: '50450000', commodity: 'VND' }],
    });
    await closeManualDeposit(db.sql, { depositId: dep.depositId, onDate: '2026-03-10' });
    const x = await getDeposit(db.sql, dep.depositId);
    expect(x.closedOn).toBe('2026-03-10');
    expect(x.closeKind).toBe('early');
    await rejects(recordDepositInterest(db.sql, { depositId: dep.depositId, onDate: '2026-03-11', gross: d('1'), idempotencyKey: 'after' }));
  });
});

describe('closing manual deposits: guards', () => {
  it('rejects early settlement of a manual deposit', async () => {
    const x = await createDeposit(db.sql, {
      name: 'Tay A', currency: 'VND', principal: d('1000000'), openedOn: '2026-06-01', interestMode: 'manual', payoutAccountId: tcb, funding: 'opening',
    });
    await rejects(closeDepositEarly(db.sql, { depositId: x.depositId, onDate: '2026-07-01', received: d('1000000') }));
  });

  it('close date must not precede the opening or the last posting on the deposit account', async () => {
    const x = await createDeposit(db.sql, {
      name: 'Tay B', currency: 'VND', principal: d('1000000'), openedOn: '2026-06-01', interestMode: 'manual', payoutAccountId: tcb, funding: 'opening',
    });
    await recordTransaction(db.sql, {
      occurredOn: '2026-08-10', description: 'Rút hết', source: 'manual',
      postings: [{ accountId: x.accountId, amount: '-1000000', commodity: 'VND' }, { accountId: tcb, amount: '1000000', commodity: 'VND' }],
    });
    await rejects(closeManualDeposit(db.sql, { depositId: x.depositId, onDate: '2026-05-31' }));
    await rejects(closeManualDeposit(db.sql, { depositId: x.depositId, onDate: '2026-08-09' }));
    await closeManualDeposit(db.sql, { depositId: x.depositId, onDate: '2026-08-10' });
    expect((await getDeposit(db.sql, x.depositId)).closedOn).toBe('2026-08-10');
  });
});
