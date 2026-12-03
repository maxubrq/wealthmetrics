import { beforeAll, describe, expect, it } from 'vitest';
import { balanceOf, balances, listAccounts, recordTransaction, rollup } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
let cash: number;
let salary: number;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
  salary = fx.acc('personal', 'Thu nhập:Lương').id;
  const rec = (occurredOn: string, from: number, to: number, amount: string, status: 'posted' | 'draft' = 'posted') =>
    recordTransaction(db.sql, {
      bookId: fx.personal.id,
      occurredOn,
      description: `${occurredOn} ${amount}`,
      source: 'test',
      status,
      postings: [
        { accountId: to, amount, commodity: 'VND' },
        { accountId: from, amount: `-${amount}`, commodity: 'VND' },
      ],
    });
  await rec('2026-11-01', salary, tcb, '80000000');
  await rec('2026-11-15', tcb, cash, '5000000');
  await rec('2026-12-01', tcb, cash, '2000000');
  await rec('2026-12-02', tcb, cash, '999000000', 'draft');
});

describe('balances', () => {
  it('sums posted lines up to and including the date', async () => {
    expect((await balanceOf(db.sql, tcb, 'VND', '2026-10-31')).toFixed()).toBe('0');
    expect((await balanceOf(db.sql, tcb, 'VND', '2026-11-01')).toFixed()).toBe('80000000');
    expect((await balanceOf(db.sql, tcb, 'VND', '2026-11-30')).toFixed()).toBe('75000000');
    expect((await balanceOf(db.sql, tcb, 'VND', '2026-12-31')).toFixed()).toBe('73000000');
    expect((await balanceOf(db.sql, cash, 'VND', '2026-12-31')).toFixed()).toBe('7000000');
  });

  it('ignores drafts', async () => {
    expect((await balanceOf(db.sql, cash, 'VND', '2026-12-31')).toFixed()).toBe('7000000');
  });

  it('rolls children up into parents', async () => {
    const accounts = await listAccounts(db.sql, { bookId: fx.personal.id });
    const r = rollup(accounts, await balances(db.sql, { asOf: '2026-12-31', bookId: fx.personal.id }));
    expect(r.get(fx.acc('personal', 'Tài sản:Tiền').id)?.get('VND')?.toFixed()).toBe('80000000');
    expect(r.get(fx.acc('personal', 'Tài sản').id)?.get('VND')?.toFixed()).toBe('80000000');
    expect(r.get(fx.acc('personal', 'Thu nhập').id)?.get('VND')?.toFixed()).toBe('-80000000');
  });
});
