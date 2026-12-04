import { beforeAll, describe, expect, it } from 'vitest';
import {
  approveProposal,
  buildSchedule,
  collectLoan,
  createLoan,
  Decimal,
  getLoan,
  installmentsOf,
  lateLoans,
  listProposals,
  loanStatus,
  netWorth,
  provisionLoan,
  runSchedules,
  setOpeningBalance,
  writeBackProvision,
  writeOffLoan,
} from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
const d = (s: string) => new Decimal(s);
const nw = async (asOf: string) => (await netWorth(db.sql, { asOf, display: 'VND' })).netWorth.toFixed();
const bal = async (path: string) => {
  const [r] = await db.sql<{ s: string }[]>`
    select coalesce(sum(p.amount), 0)::text as s from wm_postings p join wm_transactions t on t.id = p.transaction_id
    where t.status = 'posted' and p.account_id = ${fx.acc('personal', path).id}`;
  return d(r?.s ?? '0').toFixed();
};

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('100000000'), asOf: '2025-12-31' });
});

describe('repayment schedules', () => {
  const base = { principal: d('12000000'), rate: d('0.12'), dayCount: 'act365' as const, disbursedOn: '2026-01-10', count: 3, periodMonths: 1, decimals: 0 };
  const rows = (s: ReturnType<typeof buildSchedule>) => s.map((i) => [i.dueOn, i.principal.toFixed(), i.interest.toFixed()]);

  it('equal principal: interest on what is still out, by day count', () => {
    expect(rows(buildSchedule({ ...base, repayment: 'equal_principal' }))).toEqual([
      ['2026-02-10', '4000000', '122301'],
      ['2026-03-10', '4000000', '73644'],
      ['2026-04-10', '4000000', '40767'],
    ]);
  });

  it('annuity: equal payments at the monthly rate, the last clears the rest', () => {
    expect(rows(buildSchedule({ ...base, repayment: 'annuity' }))).toEqual([
      ['2026-02-10', '3960265', '120000'],
      ['2026-03-10', '3999868', '80397'],
      ['2026-04-10', '4039867', '40399'],
    ]);
  });

  it('bullet: one payment at the end of the term', () => {
    expect(rows(buildSchedule({ ...base, repayment: 'bullet', count: 1, periodMonths: 12 }))).toEqual([['2027-01-10', '12000000', '1440000']]);
  });
});

describe('a loan from disbursement to write-off', () => {
  it('each step books the right entry and moves net worth as SPEC says', async () => {
    const start = await nw('2026-01-09');
    const { loanId, accountId } = await createLoan(db.sql, {
      counterparty: 'Người vay A', currency: 'VND', principal: d('12000000'), rate: d('0.12'),
      disbursedOn: '2026-01-10', repayment: 'equal_principal', count: 3, periodMonths: 1, from: { accountId: tcb },
    });
    // Disbursement: an asset for an asset.
    expect(await nw('2026-01-10')).toBe(start);
    expect(await installmentsOf(db.sql, loanId)).toHaveLength(3);

    // The first instalment enters the inbox and attaches to the bank line; interest is income.
    expect((await runSchedules(db.sql, '2026-02-01')).proposals).toBe(1);
    const p = (await listProposals(db.sql)).find((x) => x.scheduleKey === `loan:${loanId}:v1:1`);
    expect(p?.postings.map((l) => [l.accountId, l.amount])).toEqual([
      [tcb, '4122301'],
      [accountId, '-4000000'],
      [fx.acc('personal', 'Thu nhập:Lãi cho vay').id, '-122301'],
    ]);
    expect((await importRows(db.sql, tcb, [['2026-02-10', '4122301', 'NGUOI VAY A TRA KY 1', 'L1']])).outcomes.attached).toBe(1);
    await approveProposal(db.sql, p?.id ?? 0);
    expect(d(await nw('2026-02-10')).minus(start).toFixed()).toBe('122301');

    // The second instalment is not paid: late, no entry.
    const loan = await getLoan(db.sql, loanId);
    expect(await loanStatus(db.sql, loan, '2026-03-10')).toMatchObject({ lateDays: 0 });
    expect(await loanStatus(db.sql, loan, '2026-03-15')).toMatchObject({ lateDays: 5, lateSince: '2026-03-10' });
    expect((await lateLoans(db.sql, '2026-03-15')).map((x) => x.loan.id)).toEqual([loanId]);
    expect(await nw('2026-03-15')).toBe(await nw('2026-02-10'));

    // Doubtful: provide for 4.000.000; net worth falls by that.
    const before = d(await nw('2026-03-30'));
    await provisionLoan(db.sql, { loanId, onDate: '2026-03-31', amount: d('4000000') });
    expect(d(await nw('2026-03-31')).minus(before).toFixed()).toBe('-4000000');
    expect(await bal('Chi phí:Dự phòng nợ khó đòi')).toBe('4000000');
    await rejectsWith(provisionLoan(db.sql, { loanId, onDate: '2026-03-31', amount: d('4000001') }), 'invalid_input');

    // Part of it comes back: principal collected, 2.000.000 of the provision written back to income.
    await collectLoan(db.sql, { loanId, cashAccountId: tcb, onDate: '2026-04-15', principal: d('2000000') });
    expect(d(await nw('2026-04-15')).minus(await nw('2026-04-14')).toFixed()).toBe('0');
    await writeBackProvision(db.sql, { loanId, onDate: '2026-04-15', amount: d('2000000') });
    expect(d(await nw('2026-04-15')).minus(await nw('2026-04-14')).toFixed()).toBe('2000000');
    expect(await bal('Thu nhập:Hoàn nhập dự phòng')).toBe('-2000000');
    // The expense of March stays as it was.
    expect(await bal('Chi phí:Dự phòng nợ khó đòi')).toBe('4000000');
    expect(await loanStatus(db.sql, loan, '2026-04-30')).toMatchObject({ provision: d('2000000') });

    // Write-off: 6.000.000 owed, 2.000.000 provided; 4.000.000 more expense, the loan closes.
    const w = d(await nw('2026-05-30'));
    await writeOffLoan(db.sql, { loanId, onDate: '2026-05-31' });
    expect(d(await nw('2026-05-31')).minus(w).toFixed()).toBe('-4000000');
    expect(await bal('Chi phí:Dự phòng nợ khó đòi')).toBe('8000000');
    expect(await bal('Tài sản:Cho vay:Dự phòng')).toBe('0');
    expect((await getLoan(db.sql, loanId)).closedOn).toBe('2026-05-31');
    expect(await lateLoans(db.sql, '2026-06-30')).toEqual([]);
    // Start to end: interest 122.301 − provision 4.000.000 + write-back 2.000.000 − write-off 4.000.000.
    expect(d(await nw('2026-06-30')).minus(start).toFixed()).toBe(d('122301').minus('4000000').plus('2000000').minus('4000000').toFixed());
  });

  it('collecting everything closes the loan; an interest-free bullet loan from before the ledger', async () => {
    const { loanId } = await createLoan(db.sql, {
      counterparty: 'Người vay B', currency: 'VND', principal: d('5000000'), disbursedOn: '2025-06-01',
      repayment: 'bullet', periodMonths: 12, from: 'opening',
    });
    await rejectsWith(collectLoan(db.sql, { loanId, cashAccountId: tcb, onDate: '2026-06-01', principal: d('5000001') }), 'invalid_input');
    const r = await collectLoan(db.sql, { loanId, cashAccountId: tcb, onDate: '2026-06-01', principal: d('5000000') });
    expect(r.closed).toBe(true);
    expect((await getLoan(db.sql, loanId)).closedOn).toBe('2026-06-01');
  });
});
