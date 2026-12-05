import { beforeAll, describe, expect, it } from 'vitest';
import {
  buy,
  createAccount,
  createDeposit,
  createRecurringRule,
  Decimal,
  endOfYear,
  ensureInstrument,
  forecast,
  listAssumptions,
  recordTransaction,
  setAssumption,
  setManualPrice,
  setManualRate,
  setOpeningBalance,
} from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
const d = (s: string) => new Decimal(s);
const P = (path: string) => fx.acc('personal', path).id;
const post = (on: string, debit: number, credit: number, amount: string) =>
  recordTransaction(db.sql, {
    occurredOn: on, description: 'test', source: 'test',
    postings: [{ accountId: debit, amount, commodity: 'VND' }, { accountId: credit, amount: `-${amount}`, commodity: 'VND' }],
  });

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = P('Tài sản:Tiền:Techcombank');
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('1000000000'), asOf: '2026-11-30' });
  await createRecurringRule(db.sql, {
    name: 'Netflix', accountId: tcb, counterAccountId: P('Chi phí:Subscription và dịch vụ số'),
    amount: d('-260000'), freq: 'monthly', startOn: '2026-12-15',
  });
});

describe('forecast', () => {
  it('opening balance and one recurring item: no history, no band', async () => {
    const f = await forecast(db.sql, { today: '2026-12-05', to: '2026-12-31', display: 'VND' });
    expect(f.center.toFixed()).toBe(String(1_000_000_000 - 260_000));
    expect(f.basis.months).toBe(0);
    expect(f.band).toBeNull();
    expect(f.months.map((m) => m.month)).toEqual(['2026-12-01']);
    expect(endOfYear('2026-12-05')).toBe('2026-12-31');
    expect(endOfYear('2026-12-30')).toBe('2026-12-31');
    expect(endOfYear('2026-12-31')).toBe('2027-12-31');
  });

  it('known items land in their month: deposit interest at maturity', async () => {
    await createDeposit(db.sql, {
      name: 'Sổ TK', currency: 'VND', principal: d('100000000'), rate: d('0.06'), openedOn: '2026-11-30', maturesOn: '2027-02-28',
      rollover: 'none', payoutAccountId: tcb, funding: 'opening',
    });
    const f = await forecast(db.sql, { today: '2026-12-05', to: '2027-02-28', display: 'VND' });
    // Interest 509.589 (Dec), 509.589 (Jan), 443.836 (Feb); Netflix -260.000 each month.
    expect(f.months.map((m) => [m.month, m.known.toFixed()])).toEqual([
      ['2026-12-01', '249589'], ['2027-01-01', '249589'], ['2027-02-01', '183836'],
    ]);
    expect(f.items.some((i) => i.source === 'deposit' && i.on === '2027-02-28')).toBe(true);
  });

  it('three synthetic months: totals add up to center and the band surrounds it', async () => {
    const acc = (p: string) => P(p);
    await post('2026-12-12', tcb, acc('Thu nhập:Lương'), '30000000');
    await post('2026-12-15', acc('Chi phí:Ăn uống'), tcb, '2000000');
    await post('2027-01-12', tcb, acc('Thu nhập:Lương'), '32000000');
    await post('2027-01-15', acc('Chi phí:Ăn uống'), tcb, '3000000');
    await post('2027-02-12', tcb, acc('Thu nhập:Lương'), '31000000');
    await post('2027-02-15', acc('Chi phí:Ăn uống'), tcb, '2500000');
    const f = await forecast(db.sql, { today: '2027-03-10', to: '2027-05-31', display: 'VND' });
    expect(f.basis.months).toBe(3);
    expect(f.months).toHaveLength(3);
    const sum = f.months.reduce((a, m) => a.plus(m.total), f.start);
    expect(sum.toFixed()).toBe(f.center.toFixed());
    for (const m of f.months) expect(m.total.toFixed()).toBe(m.income.plus(m.known).plus(m.variable).plus(m.growth).toFixed());
    // Income history 30M, 32M, 31M: avg3 = 31.000.000. Rates 32/30-1 = 1/15 and 31/32-1 = -1/32;
    // median of two = their mean = 17/960 = 0,0177083 (inside the 30 % cap). Segments: 11-31/03 is
    // 21/31 of March (index 1), April and May are whole (index 2, 3).
    // March = 31M x (977/960) x 21/31 = 21.371.875 exactly.
    // April = 31M x (977/960)^2 = 29.590.399.000.000 / 921.600 = 32.107.637,80 -> 32.107.638.
    expect(f.months.map((m) => m.month)).toEqual(['2027-03-01', '2027-04-01', '2027-05-01']);
    expect(f.months[0]!.income.toFixed()).toBe('21371875');
    expect(f.months[1]!.income.toFixed()).toBe('32107638');
    // Variable: expenses -2M, -3M, -2,5M, avg6 = -2.500.000. March = -2.500.000 x 21/31 = -1.693.548,39 -> -1.693.548.
    expect(f.months[0]!.variable.toFixed()).toBe('-1693548');
    expect(f.months[1]!.variable.toFixed()).toBe('-2500000');
    // Band: nets 28M, 29M, 28,5M, mean 28,5M, squared deviations 0,25M^2 + 0,25M^2 + 0 = 5e11,
    // sample variance 2,5e11, stdev 500.000. Months ahead = 21/31 + 2 = 83/31, sqrt = 1,6362822.
    // Half-width = 818.141,09 -> 818.141.
    expect(f.band).not.toBeNull();
    expect(f.center.minus(f.band!.low).toFixed()).toBe('818141');
    expect(f.band!.high.minus(f.center).toFixed()).toBe('818141');
  });

  it('stock growth assumption of 12 %: twelve full months add 12 % of the position', async () => {
    await ensureInstrument(db.sql, { code: 'FPT', name: 'FPT Corp', kind: 'stock', quote: 'VND', unit: 'cp' });
    const broker = (await createAccount(db.sql, { parentId: P('Tài sản:Đầu tư'), name: 'TCBS', subtype: 'investment' })).id;
    await buy(db.sql, { accountId: broker, cashAccountId: tcb, commodity: 'FPT', quantity: d('1000'), price: d('100000'), occurredOn: '2027-01-05' });
    await setManualPrice(db.sql, { commodity: 'FPT', onDate: '2027-03-31', price: d('100000') });
    await setAssumption(db.sql, 'stock', d('0.12'));
    expect((await listAssumptions(db.sql)).map((a) => [a.kind, a.annualRate.toFixed()])).toEqual([['stock', '0.12']]);
    const f = await forecast(db.sql, { today: '2027-03-31', to: '2028-03-31', display: 'VND' });
    expect(f.months).toHaveLength(12);
    const sum = f.months.reduce((a, m) => a.plus(m.growth), d('0'));
    expect(sum.minus('12000000').abs().lte(12)).toBe(true);
  });

  it('to = today gives center = start; to beyond ten years is invalid', async () => {
    const f = await forecast(db.sql, { today: '2026-12-05', to: '2026-12-05', display: 'VND' });
    expect(f.months).toEqual([]);
    expect(f.band).toBeNull();
    expect(f.center.toFixed()).toBe(f.start.toFixed());
    await rejectsWith(forecast(db.sql, { today: '2026-12-05', to: '2040-01-01', display: 'VND' }), 'invalid_input');
  });

  it('USD display uses a manual rate and rounds to cents', async () => {
    await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2026-12-01', price: d('25317') });
    const f = await forecast(db.sql, { today: '2026-12-05', to: '2027-01-31', display: 'USD' });
    expect(f.display).toBe('USD');
    expect(f.center.decimalPlaces()).toBeLessThanOrEqual(2);
    for (const m of f.months) expect(m.total.decimalPlaces()).toBeLessThanOrEqual(2);
    expect(f.center.gt(0)).toBe(true);
  });

  it('assumption input is checked', async () => {
    await rejectsWith(setAssumption(db.sql, 'fiat', d('0.05')), 'invalid_input');
    await rejectsWith(setAssumption(db.sql, 'stock', d('1.5')), 'invalid_input');
    await setAssumption(db.sql, 'stock', d('0.1'));
    expect((await listAssumptions(db.sql))[0]!.annualRate.toFixed()).toBe('0.1');
  });
});
