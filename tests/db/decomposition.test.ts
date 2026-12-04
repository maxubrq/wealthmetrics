import { beforeAll, describe, expect, it } from 'vitest';
import {
  buy,
  createDeposit,
  createLoan,
  decompose,
  Decimal,
  ensureInstrument,
  netWorth,
  portfolio,
  recordTransaction,
  runSchedules,
  setManualPrice,
  setManualRate,
  setOpeningBalance,
} from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const d = (s: string) => new Decimal(s);

/**
 * January 2026, synthetic: VND and USD cash, a salary, a deposit with its month-end accrual, a loan,
 * FPT (VN stock), AAPL (priced in USD) and gold. Every part computed by hand below.
 */
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  const usd = fx.acc('personal', 'Tài sản:Tiền:VIB USD').id;
  await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2025-12-31', price: d('25000') });
  await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2026-01-31', price: d('26000') });
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('100000000'), asOf: '2025-12-31' });
  await setOpeningBalance(db.sql, { accountId: usd, amount: d('1000'), asOf: '2025-12-31' });

  await createDeposit(db.sql, { name: 'Sổ 3 tháng', currency: 'VND', principal: d('50000000'), rate: d('0.06'), openedOn: '2026-01-01', termMonths: 3, payoutAccountId: tcb, funding: { accountId: tcb } });
  await createLoan(db.sql, { counterparty: 'Người vay C', currency: 'VND', principal: d('10000000'), disbursedOn: '2026-01-05', repayment: 'bullet', periodMonths: 6, from: { accountId: tcb } });
  await recordTransaction(db.sql, {
    occurredOn: '2026-01-10', description: 'Lương', source: 'manual',
    postings: [
      { accountId: tcb, amount: d('20000000'), commodity: 'VND' },
      { accountId: fx.acc('personal', 'Thu nhập:Lương').id, amount: d('-20000000'), commodity: 'VND' },
    ],
  });
  const inv = (p: string) => fx.acc('personal', p).id;
  await ensureInstrument(db.sql, { code: 'FPT', name: 'FPT', kind: 'stock', quote: 'VND' });
  await ensureInstrument(db.sql, { code: 'AAPL', name: 'Apple', kind: 'stock', quote: 'USD', decimals: 0 });
  await ensureInstrument(db.sql, { code: 'SJC', name: 'Vàng SJC', kind: 'metal', quote: 'VND', unit: 'lượng' });
  await buy(db.sql, { accountId: inv('Tài sản:Đầu tư:Vàng'), cashAccountId: tcb, commodity: 'SJC', quantity: d('0.5'), price: d('80000000'), occurredOn: '2026-01-12' });
  await buy(db.sql, { accountId: inv('Tài sản:Đầu tư:Chứng khoán VN'), cashAccountId: tcb, commodity: 'FPT', quantity: d('100'), price: d('100000'), fee: d('50000'), occurredOn: '2026-01-15' });
  await buy(db.sql, { accountId: inv('Tài sản:Đầu tư:Chứng khoán quốc tế'), cashAccountId: usd, commodity: 'AAPL', quantity: d('2'), price: d('200'), occurredOn: '2026-01-20' });
  await setManualPrice(db.sql, { commodity: 'FPT', onDate: '2026-01-31', price: d('110000') });
  await setManualPrice(db.sql, { commodity: 'AAPL', onDate: '2026-01-31', price: d('210') });
  await setManualPrice(db.sql, { commodity: 'SJC', onDate: '2026-01-31', price: d('82000000') });
  await runSchedules(db.sql, '2026-01-31', 0);
});

describe('net worth change: savings, price, FX', () => {
  it('matches the hand-worked January in VND', async () => {
    const r = await decompose(db.sql, { from: '2025-12-31', to: '2026-01-31', display: 'VND' });
    // Savings: salary 20.000.000 + deposit accrual 50M × 6 % × 31/365 = 254.795. The loan and the deposit are asset for asset.
    expect(r.savings.toFixed()).toBe('20254795');
    // Price: FPT fee −50.000 + 100 × 10.000; AAPL 2 × 10 USD × 25.000; gold 0,5 × 2.000.000.
    expect(r.price.toFixed()).toBe('2450000');
    // FX: 600 USD cash and 2 × 210 USD of AAPL, both × (26.000 − 25.000).
    expect(r.fx.toFixed()).toBe('1020000');
    const nw0 = (await netWorth(db.sql, { asOf: '2025-12-31', display: 'VND' })).netWorth;
    const nw1 = (await netWorth(db.sql, { asOf: '2026-01-31', display: 'VND' })).netWorth;
    expect(r.change.toFixed()).toBe(nw1.minus(nw0).toFixed());
    expect(r.savings.plus(r.price).plus(r.fx).toFixed()).toBe(r.change.toFixed());
  });

  it('in USD the VN assets carry the FX part and AAPL does not; still adds up to the cent', async () => {
    const r = await decompose(db.sql, { from: '2025-12-31', to: '2026-01-31', display: 'USD' });
    expect(r.savings.plus(r.price).plus(r.fx).toFixed()).toBe(r.change.toFixed());
    expect(r.fx.isNegative()).toBe(true);
  });

  it('a span with no entries and no price moves is all zero', async () => {
    const r = await decompose(db.sql, { from: '2026-01-31', to: '2026-01-31', display: 'VND' });
    expect([r.change, r.savings, r.price, r.fx].map((x) => x.toFixed())).toEqual(['0', '0', '0', '0']);
  });
});

describe('portfolio (Investments screen)', () => {
  it('values positions at the latest price against their remaining cost', async () => {
    const p = await portfolio(db.sql, { asOf: '2026-01-31', display: 'VND' });
    const rows = p.positions.map((x) => [x.commodity, x.quantity.toFixed(), x.value?.toFixed(), x.costShown?.toFixed(), x.unrealised?.toFixed()]);
    expect(rows).toEqual([
      // 2 × 210 USD × 26.000; cost 400 USD at today's rate.
      ['AAPL', '2', '10920000', '10400000', '520000'],
      ['FPT', '100', '11000000', '10050000', '950000'],
      ['SJC', '0.5', '41000000', '40000000', '1000000'],
    ]);
    expect(p.value.toFixed()).toBe('62920000');
    expect(p.unrealised.toFixed()).toBe('2470000');
    expect(p.realisedThisYear.toFixed()).toBe('0');
    expect(p.byKind.map((k) => k.kind)).toEqual(['metal', 'stock']);
  });
});
