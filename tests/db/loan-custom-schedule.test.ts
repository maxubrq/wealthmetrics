import { beforeAll, describe, expect, it } from 'vitest';
import { collectLoan, createLoan, Decimal, getLoan, installmentsOf, loanStatus, rescheduleLoan, setOpeningBalance } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
const d = (s: string) => new Decimal(s);

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('100000000'), asOf: '2025-12-31' });
});

const lend = (counterparty: string, installments: { dueOn: string; principal: Decimal; interest: Decimal }[]) =>
  createLoan(db.sql, {
    counterparty, currency: 'VND', principal: d('10000000'), disbursedOn: '2026-01-10', repayment: 'custom', installments, from: { accountId: tcb },
  });

describe('custom repayment schedules', () => {
  it('stores the instalments as entered', async () => {
    const { loanId } = await lend('Người vay lịch riêng', [
      { dueOn: '2026-03-01', principal: d('3000000'), interest: d('100000') },
      { dueOn: '2026-07-01', principal: d('7000000'), interest: d('250000') },
    ]);
    const rows = await installmentsOf(db.sql, loanId);
    expect(rows.map((r) => [r.dueOn, r.principal.toFixed(), r.interest.toFixed()])).toEqual([
      ['2026-03-01', '3000000', '100000'],
      ['2026-07-01', '7000000', '250000'],
    ]);
  });

  it('refuses principal that does not add up, and dates out of order', async () => {
    await rejectsWith(lend('Sai tổng', [{ dueOn: '2026-03-01', principal: d('9000000'), interest: d('0') }]), 'invalid_input');
    await rejectsWith(
      lend('Sai ngày', [
        { dueOn: '2026-05-01', principal: d('5000000'), interest: d('0') },
        { dueOn: '2026-04-01', principal: d('5000000'), interest: d('0') },
      ]),
      'invalid_input',
    );
  });

  it('a new schedule covers what is still owed and keeps what was collected', async () => {
    const { loanId } = await lend('Người vay đổi lịch', [{ dueOn: '2026-06-01', principal: d('10000000'), interest: d('500000') }]);
    await collectLoan(db.sql, { loanId, cashAccountId: tcb, onDate: '2026-03-01', principal: d('4000000'), interest: d('0') });
    await rejectsWith(rescheduleLoan(db.sql, loanId, [{ dueOn: '2026-09-01', principal: d('10000000'), interest: d('0') }], '2026-03-02'), 'invalid_input');
    await rescheduleLoan(
      db.sql,
      loanId,
      [
        { dueOn: '2026-06-01', principal: d('3000000'), interest: d('200000') },
        { dueOn: '2026-09-01', principal: d('3000000'), interest: d('200000') },
      ],
      '2026-03-02',
    );
    const loan = await getLoan(db.sql, loanId);
    const s = await loanStatus(db.sql, loan, '2026-03-02');
    expect(s.outstanding.toFixed()).toBe('6000000');
    expect(s.next?.dueOn).toBe('2026-06-01');
    expect(s.lateDays).toBe(0);
  });
});
