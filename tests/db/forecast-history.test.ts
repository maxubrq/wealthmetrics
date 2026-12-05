import { beforeAll, describe, expect, it } from 'vitest';
import { createAccount, createRecurringRule, Decimal, PriceBook, recordTransaction, runRecurring, setManualRate, setOpeningBalance } from '@/src/ledger';
import { monthlyHistory } from '@/src/ledger/forecast/history';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const P = (path: string) => fx.acc('personal', path).id;
const B = (path: string) => fx.acc('business', path).id;
const post = (on: string, debit: number, credit: number, amount: string, commodity = 'VND') =>
  recordTransaction(db.sql, {
    occurredOn: on, description: 'test', source: 'test',
    postings: [{ accountId: debit, amount, commodity }, { accountId: credit, amount: `-${amount}`, commodity }],
  });
const hist = async (today: string) =>
  monthlyHistory(db.sql, { today, display: 'VND', prices: await PriceBook.load(db.sql, today) });

describe('monthlyHistory (SPEC "Dự báo 31/12")', () => {
  it('an empty ledger has no first month and no complete months', async () => {
    const h = await hist('2027-02-10');
    expect(h.firstMonth).toBeNull();
    expect(h.complete).toEqual([]);
    expect(h.current.income.toFixed()).toBe('0');
  });

  it('complete months run from the month after the earliest entry to the month before today', async () => {
    const tcb = P('Tài sản:Tiền:Techcombank');
    await setOpeningBalance(db.sql, { accountId: tcb, amount: new Decimal('10000000'), asOf: '2026-11-30' });
    await post('2026-12-12', tcb, P('Thu nhập:Lương'), '30000000');
    await post('2026-12-15', P('Chi phí:Ăn uống'), tcb, '2000000');
    await post('2027-01-12', tcb, P('Thu nhập:Lương'), '32000000');
    await post('2027-02-03', tcb, P('Thu nhập:Lương'), '1000000');
    const h = await hist('2027-02-10');
    expect(h.firstMonth).toBe('2026-12-01');
    expect(h.complete.map((m) => m.month)).toEqual(['2026-12-01', '2027-01-01']);
    expect(h.complete[0]).toMatchObject({ income: new Decimal('30000000'), expense: new Decimal('-2000000'), net: new Decimal('28000000') });
    expect(h.complete[1]?.income.toFixed()).toBe('32000000');
    expect(h.current.month).toBe('2027-02-01');
    expect(h.current.income.toFixed()).toBe('1000000');
    expect((await monthlyHistory(db.sql, { today: '2027-02-10', display: 'VND', prices: await PriceBook.load(db.sql, '2027-02-10'), maxMonths: 1 })).complete.map((m) => m.month)).toEqual(['2027-01-01']);
  });

  it('interest and recurring entries stay in raw but leave complete', async () => {
    const tcb = P('Tài sản:Tiền:Techcombank');
    await post('2027-01-20', tcb, P('Thu nhập:Lãi tiền gửi'), '500000');
    await createRecurringRule(db.sql, { name: 'Tien nha', accountId: tcb, counterAccountId: P('Chi phí:Nhà ở và tiện ích'), amount: new Decimal('-8000000'), freq: 'monthly', startOn: '2027-01-05', autoPost: true });
    expect(await runRecurring(db.sql, '2027-01-05')).toMatchObject({ posted: 1 });
    const h = await hist('2027-02-10');
    const jan = (a: typeof h.complete) => a.find((m) => m.month === '2027-01-01');
    expect(jan(h.complete)?.income.toFixed()).toBe('32000000');
    expect(jan(h.complete)?.expense.toFixed()).toBe('0');
    expect(jan(h.raw)?.income.toFixed()).toBe('32500000');
    expect(jan(h.raw)?.expense.toFixed()).toBe('-8000000');
  });

  it('a commodity without a rate is skipped and listed; the rest stays correct', async () => {
    const appStore = (await createAccount(db.sql, { parentId: B('Thu nhập:Doanh thu gộp'), name: 'App Store test' })).id;
    await post('2027-01-15', B('Tài sản:Số dư chờ rút:Payoneer'), appStore, '100', 'USD');
    const h = await hist('2027-02-10');
    expect(h.missingRates).toEqual(['USD']);
    expect(h.complete.find((m) => m.month === '2027-01-01')?.income.toFixed()).toBe('32000000');
  });

  it('business USD revenue converts at today\'s rate; the withdrawal pair adds no income', async () => {
    await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2027-02-01', price: new Decimal('25000') });
    await recordTransaction(db.sql, {
      occurredOn: '2027-01-16', description: 'withdraw out', source: 'test',
      postings: [
        { accountId: B('Vốn chủ:Rút về Cá nhân'), amount: '50', commodity: 'USD' },
        { accountId: B('Tài sản:Số dư chờ rút:Payoneer'), amount: '-50', commodity: 'USD' },
      ],
    });
    await recordTransaction(db.sql, {
      occurredOn: '2027-01-16', description: 'withdraw in', source: 'test',
      postings: [
        { accountId: P('Tài sản:Tiền:VIB USD'), amount: '50', commodity: 'USD' },
        { accountId: P('Thu nhập:Rút từ Kinh doanh'), amount: '-50', commodity: 'USD' },
      ],
    });
    const h = await hist('2027-02-10');
    expect(h.missingRates).toEqual([]);
    expect(h.complete.find((m) => m.month === '2027-01-01')?.income.toFixed()).toBe('34500000'); // 32M + 100 USD
    expect(h.raw.find((m) => m.month === '2027-01-01')?.income.toFixed()).toBe('36250000'); // + 500k interest + 1.25M withdrawal
  });
});
