import { beforeAll, describe, expect, it } from 'vitest';
import { buy, createAccount, Decimal, ensureInstrument, forecast, setAssumption, setManualPrice, setOpeningBalance } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const d = (s: string) => new Decimal(s);

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  const cash = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: cash, amount: d('1000000000'), asOf: '2026-12-31' });
  await ensureInstrument(db.sql, { code: 'FPT', name: 'FPT Corp', kind: 'stock', quote: 'VND', unit: 'cp' });
  const broker = (await createAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Đầu tư').id, name: 'TCBS', subtype: 'investment' })).id;
  await buy(db.sql, { accountId: broker, cashAccountId: cash, commodity: 'FPT', quantity: d('1000'), price: d('100000'), occurredOn: '2027-01-05' });
  await setManualPrice(db.sql, { commodity: 'FPT', onDate: '2027-04-10', price: d('100000') });
  await setAssumption(db.sql, 'stock', d('0.12'));
});

describe('growth assumption on a mid-month start', () => {
  it('segments use cumulative months from today, not the calendar index', async () => {
    // Position 1.000 x 100.000 = 100.000.000, 12 %/year, today 10/04: April 11-30 is 20/30 = 2/3 of a month.
    // Segment 1: 100M x (1,12^(1/18) - 1); 1,12^(1/18) = exp(0,1133287/18) = 1,0063159 -> about 631.590.
    // Segment 2 (May, whole month): 100M x (1,12^(5/36) - 1,12^(1/18)); 1,12^(5/36) = exp(0,0157401) = 1,0158646
    // -> about 954.872. Using (index-1)/12 would give 100M x (1,12^(1/12) - 1) = about 949.000 for the first.
    const f = await forecast(db.sql, { today: '2027-04-10', to: '2027-05-31', display: 'VND' });
    const r = d('1.12');
    const g1 = d('100000000').times(r.pow(d('2').div(3).div(12)).minus(1)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    const g2 = d('100000000').times(r.pow(d('5').div(3).div(12)).minus(r.pow(d('2').div(3).div(12)))).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    expect(f.months[0]!.growth.toFixed()).toBe(g1.toFixed());
    expect(f.months[1]!.growth.toFixed()).toBe(g2.toFixed());
    expect(f.months[0]!.growth.gte(631_000) && f.months[0]!.growth.lte(632_000)).toBe(true);
    expect(f.months[1]!.growth.gte(954_000) && f.months[1]!.growth.lte(955_500)).toBe(true);
  });
});
