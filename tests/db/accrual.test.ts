import { beforeAll, describe, expect, it } from 'vitest';
import {
  approveProposal,
  balanceOf,
  bondAccruedToDate,
  bondReceivable,
  buy,
  closeDepositEarly,
  createAccount,
  createDeposit,
  Decimal,
  ensureInstrument,
  getDeposit,
  getTransaction,
  listDeposits,
  listProposals,
  runSchedules,
  setOpeningBalance,
  yearFraction,
  accruedToDate,
} from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
const d = (s: string) => new Decimal(s);
const income = (path: string) => fx.acc('personal', path).id;
const total = async (accountId: number, commodity = 'VND', asOf = '2027-12-31') => (await balanceOf(db.sql, accountId, commodity, asOf)).toFixed();

/** Accrual entries on an account, by date (synthetic deposits, hand-computed figures). */
async function accruals(accountId: number): Promise<[string, string][]> {
  const rows = await db.sql<{ on: string; amount: string }[]>`
    select t.occurred_on::text as on, p.amount::text as amount from wm_postings p join wm_transactions t on t.id = p.transaction_id
    where p.account_id = ${accountId} and t.source = 'accrual' order by t.occurred_on`;
  return rows.map((r) => [r.on, d(r.amount).toFixed()]);
}

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('1000000000'), asOf: '2025-12-31' });
});

describe('day counts', () => {
  it('act/365, act/360, act/act across a year end, 30/360', () => {
    expect(yearFraction('act365', '2026-01-15', '2026-07-15').times(365).toFixed()).toBe('181');
    expect(yearFraction('act360', '2026-01-01', '2026-01-31').times(360).toFixed()).toBe('30');
    expect(yearFraction('actact', '2027-12-01', '2028-01-31').toFixed(10)).toBe(d('31').div(365).plus(d('30').div(366)).toFixed(10));
    expect(yearFraction('30_360', '2026-01-31', '2026-02-28').times(360).toFixed()).toBe('28');
  });
});

describe('term deposits', () => {
  it('manual-interest deposits are skipped by accrual and scheduling', async () => {
    const dep = await createDeposit(db.sql, {
      name: 'Tay', currency: 'VND', principal: d('50000000'), openedOn: '2026-01-10', interestMode: 'manual', payoutAccountId: tcb, funding: 'opening',
    });
    const before = (await listProposals(db.sql)).length;
    await runSchedules(db.sql, '2026-06-30');
    expect(await accruals(dep.receivableAccountId)).toEqual([]);
    expect((await listProposals(db.sql)).length).toBe(before);
  });

  it('month ends accrue interest, the maturity draft settles the rest and attaches to the bank line', async () => {
    const dep = await createDeposit(db.sql, {
      name: 'Sổ 6 tháng', currency: 'VND', principal: d('100000000'), rate: d('0.06'), openedOn: '2026-01-15', termMonths: 6,
      payoutAccountId: tcb, funding: { accountId: tcb },
    });
    expect((await getDeposit(db.sql, dep.depositId)).maturesOn).toBe('2026-07-15');

    // Through 30/06: six month ends; running it twice books nothing new.
    expect((await runSchedules(db.sql, '2026-06-30', 0)).accruals).toBe(6);
    expect((await runSchedules(db.sql, '2026-06-30', 0)).accruals).toBe(0);
    expect(await accruals(dep.receivableAccountId)).toEqual([
      ['2026-01-31', '279452'],
      ['2026-02-28', '460274'],
      ['2026-03-31', '509589'],
      ['2026-04-30', '493151'],
      ['2026-05-31', '509589'],
      ['2026-06-30', '493150'],
    ]);
    // Accrued to a day, computed and not booked: 100M × 6 % × 177/365 on 10/07.
    expect(accruedToDate(await getDeposit(db.sql, dep.depositId), '2026-07-10').toFixed()).toBe('2909589');

    // The maturity enters the inbox 31 days ahead, once.
    expect((await runSchedules(db.sql, '2026-07-01')).proposals).toBe(1);
    expect((await runSchedules(db.sql, '2026-07-02')).proposals).toBe(0);
    const [p] = (await listProposals(db.sql)).filter((x) => x.kind === 'schedule');
    expect(p?.scheduleKey).toBe(`deposit:${dep.depositId}:maturity:2026-07-15`);
    // 181 days: 2.975.342 in all, 2.745.205 already accrued, 230.137 left.
    expect(p?.postings.map((l) => [l.accountId, l.amount])).toEqual([
      [tcb, '102975342'],
      [dep.accountId, '-100000000'],
      [dep.receivableAccountId, '-2745205'],
      [income('Thu nhập:Lãi tiền gửi'), '-230137'],
    ]);

    const r = await importRows(db.sql, tcb, [['2026-07-15', '102975342', 'TAT TOAN SO TIET KIEM', 'D1']]);
    expect(r.outcomes.attached).toBe(1);
    await approveProposal(db.sql, p?.id ?? 0);
    expect(await total(dep.accountId)).toBe('0');
    expect(await total(dep.receivableAccountId)).toBe('0');
    expect(await getDeposit(db.sql, dep.depositId)).toMatchObject({ closedOn: '2026-07-15', closeKind: 'matured' });
    // Later runs accrue nothing more for it.
    expect((await runSchedules(db.sql, '2026-08-31', 0)).accruals).toBe(0);
  });

  it('a statement line already in the inbox is absorbed when the draft is created', async () => {
    const dep = await createDeposit(db.sql, {
      name: 'Sổ 1 tháng', currency: 'VND', principal: d('36500000'), rate: d('0.05'), openedOn: '2026-09-10', termMonths: 1,
      payoutAccountId: tcb, funding: { accountId: tcb },
    });
    // 36.500.000 × 5 % × 30/365 = 150.000; the line arrives a day late and is imported first.
    await importRows(db.sql, tcb, [['2026-10-11', '36650000', 'TAT TOAN 1 THANG', 'D2']]);
    await runSchedules(db.sql, '2026-10-01');
    const p = (await listProposals(db.sql)).find((x) => x.scheduleKey === `deposit:${dep.depositId}:maturity:2026-10-10`);
    expect(p?.events.map((e) => e.description)).toEqual(['TAT TOAN 1 THANG']);
    expect((await listProposals(db.sql)).filter((x) => x.kind === 'single' && x.events.some((e) => e.description === 'TAT TOAN 1 THANG'))).toEqual([]);
  });

  it('rolls over principal and interest into a new period on approval', async () => {
    const dep = await createDeposit(db.sql, {
      name: 'Sổ tái tục', currency: 'VND', principal: d('73000000'), rate: d('0.05'), openedOn: '2026-03-01', maturesOn: '2026-03-31',
      rollover: 'principal_interest', payoutAccountId: tcb, funding: 'opening',
    });
    await runSchedules(db.sql, '2026-03-20');
    const p = (await listProposals(db.sql)).find((x) => x.scheduleKey === `deposit:${dep.depositId}:maturity:2026-03-31`);
    // 73.000.000 × 5 % × 30/365 = 300.000, added to the principal.
    expect(p?.postings.map((l) => [l.accountId, l.amount])).toEqual([
      [dep.accountId, '300000'],
      [income('Thu nhập:Lãi tiền gửi'), '-300000'],
    ]);
    await approveProposal(db.sql, p?.id ?? 0);
    const next = (await listDeposits(db.sql, { open: true })).find((x) => x.previousId === dep.depositId);
    expect(next).toMatchObject({ openedOn: '2026-03-31', maturesOn: '2026-04-30' });
    expect(next?.principal.toFixed()).toBe('73300000');
    expect(await total(dep.accountId, 'VND', '2026-03-31')).toBe('73300000');
  });

  it('closing early books what the bank paid; the difference goes against interest income', async () => {
    const dep = await createDeposit(db.sql, {
      name: 'Sổ rút trước hạn', currency: 'VND', principal: d('50000000'), rate: d('0.06'), earlyRate: d('0.001'),
      openedOn: '2026-01-15', termMonths: 12, payoutAccountId: tcb, funding: { accountId: tcb },
    });
    await runSchedules(db.sql, '2026-03-31', 0);
    // Accrued 624.658 through 31/03; the bank pays 11.644 of non-term interest on 10/04.
    const t = await closeDepositEarly(db.sql, { depositId: dep.depositId, onDate: '2026-04-10', received: d('50011644') });
    const lines = (await getTransaction(db.sql, t.transactionId)).postings.map((p) => [p.accountId, p.amount.toFixed()]);
    expect(lines).toEqual([
      [tcb, '50011644'],
      [dep.accountId, '-50000000'],
      [dep.receivableAccountId, '-624658'],
      [income('Thu nhập:Lãi tiền gửi'), '613014'],
    ]);
    expect(await getDeposit(db.sql, dep.depositId)).toMatchObject({ closedOn: '2026-04-10', closeKind: 'early' });
    await runSchedules(db.sql, '2026-06-30', 0);
    expect(await total(dep.receivableAccountId)).toBe('0');
  });
});

describe('bonds', () => {
  it('accrues by quantity held, nets interest bought, settles the coupon, then matures', async () => {
    await ensureInstrument(db.sql, {
      code: 'TP26', name: 'Trái phiếu mẫu', kind: 'bond', quote: 'VND',
      bond: { faceValue: d('100000'), couponRate: d('0.08'), couponFreq: 2, issuedOn: '2026-01-01', maturesOn: '2027-01-01' },
    });
    const acc = (await createAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Đầu tư').id, name: 'TK trái phiếu', subtype: 'investment' })).id;
    const recv = await bondReceivable(db.sql, acc, 'TP26');
    // Bought 01/03 at par with 59 days of interest paid to the seller: 129.315.
    await buy(db.sql, { accountId: acc, cashAccountId: tcb, commodity: 'TP26', quantity: d('100'), price: d('100000'), occurredOn: '2026-03-01', accruedInterest: { amount: d('129315'), receivableAccountId: recv } });

    await runSchedules(db.sql, '2026-06-30', 0);
    expect(await accruals(recv)).toEqual([
      ['2026-03-31', '67945'],
      ['2026-04-30', '65754'],
      ['2026-05-31', '67945'],
    ]);
    expect((await bondAccruedToDate(db.sql, acc, 'TP26', '2026-05-31')).toFixed()).toBe('330959');

    await runSchedules(db.sql, '2026-06-30');
    const coupon = (await listProposals(db.sql)).find((x) => x.scheduleKey === `bond:${acc}:TP26:coupon:2026-07-01`);
    // Coupon 396.712 = 201.644 accrued + 129.315 bought + 65.753 income.
    expect(coupon?.postings.map((l) => [l.accountId, l.amount])).toEqual([
      [tcb, '396712'],
      [recv, '-330959'],
      [income('Thu nhập:Lãi trái phiếu'), '-65753'],
    ]);
    await approveProposal(db.sql, coupon?.id ?? 0);
    expect(await total(recv)).toBe('0');

    await runSchedules(db.sql, '2026-12-31');
    const maturity = (await listProposals(db.sql)).find((x) => x.scheduleKey === `bond:${acc}:TP26:maturity:2027-01-01`);
    expect(maturity).toBeDefined();
    await approveProposal(db.sql, maturity?.id ?? 0);
    expect(await total(recv)).toBe('0');
    expect(await total(acc, 'TP26')).toBe('0');
    expect(await total(fx.acc('personal', 'Vốn chủ:Trung gian mua bán tài sản').id, 'TP26')).toBe('0');
    // Coupon 2: 403.288, all of it income across month ends and the payment.
    const bondIncome = await db.sql<{ s: string }[]>`
      select sum(p.amount)::text as s from wm_postings p join wm_transactions t on t.id = p.transaction_id
      where p.account_id = ${income('Thu nhập:Lãi trái phiếu')}`;
    expect(d(bondIncome[0]?.s ?? '0').neg().toFixed()).toBe(d('396712').minus('129315').plus('403288').toFixed());
  });
});
