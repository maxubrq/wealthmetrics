import { beforeAll, describe, expect, it } from 'vitest';
import {
  balanceOf,
  buy,
  createAccount,
  Decimal,
  ensureInstrument,
  getTransaction,
  lotsOf,
  netWorth,
  reverseTransaction,
  revalue,
  sell,
  setCostMethod,
  setManualPrice,
  setOpeningBalance,
} from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let cash: number;
const d = (s: string) => new Decimal(s);

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  cash = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: cash, amount: d('2000000000'), asOf: '2025-12-31' });
  await ensureInstrument(db.sql, { code: 'FPT', name: 'FPT Corp', kind: 'stock', quote: 'VND', unit: 'cp' });
});

const broker = async (name: string) =>
  (await createAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Đầu tư').id, name, subtype: 'investment' })).id;

/** Three purchases (synthetic numbers): 3.000 cp, cost 290.435.000 including fees. */
async function threeBuys(account: number) {
  await buy(db.sql, { accountId: account, cashAccountId: cash, commodity: 'FPT', quantity: d('1000'), price: d('100000'), fee: d('150000'), occurredOn: '2026-01-05' });
  await buy(db.sql, { accountId: account, cashAccountId: cash, commodity: 'FPT', quantity: d('500'), price: d('110000'), fee: d('82500'), occurredOn: '2026-02-05' });
  await buy(db.sql, { accountId: account, cashAccountId: cash, commodity: 'FPT', quantity: d('1500'), price: d('90000'), fee: d('202500'), occurredOn: '2026-03-05' });
}

const lines = async (txnId: number) =>
  (await getTransaction(db.sql, txnId)).postings.map((p) => [fx.accounts.find((a) => a.id === p.accountId)?.path ?? String(p.accountId), p.commodity, p.amount.toFixed()]);

const trading = () => fx.acc('personal', 'Vốn chủ:Trung gian mua bán tài sản').id;

describe('buying and selling', () => {
  it('average cost: buys three times, sells part, books realised gain, fee and tax as own lines', async () => {
    const acc = await broker('TCBS bình quân');
    await threeBuys(acc);
    const lots = await lotsOf(db.sql, acc, 'FPT');
    expect(lots.map((l) => [l.quantity.toFixed(), l.cost.toFixed()])).toEqual([
      ['1000', '100150000'],
      ['500', '55082500'],
      ['1500', '135202500'],
    ]);

    const s = await sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('1200'), price: d('120000'), fee: d('216000'), tax: d('144000'), occurredOn: '2026-04-01' });
    // 290.435.000 × 1.200 / 3.000 = 116.174.000; gross 144.000.000 → gain 27.826.000.
    expect(s).toMatchObject({ method: 'avg' });
    expect(s.costReleased.toFixed()).toBe('116174000');
    expect(s.realised.toFixed()).toBe('27826000');
    expect(await lines(s.transactionId)).toEqual([
      ['', 'FPT', '-1200'],
      ['Vốn chủ:Trung gian mua bán tài sản', 'FPT', '1200'],
      ['Vốn chủ:Trung gian mua bán tài sản', 'VND', '-116174000'],
      ['Tài sản:Tiền:Techcombank', 'VND', '143640000'],
      ['Chi phí:Phí và thuế đầu tư:Phí giao dịch', 'VND', '216000'],
      ['Chi phí:Phí và thuế đầu tư:Thuế bán chứng khoán', 'VND', '144000'],
      ['Thu nhập:Lãi/lỗ đầu tư đã thực hiện', 'VND', '-27826000'],
    ].map((r, i) => (i === 0 ? [expect.any(String), r[1], r[2]] : r)));

    // Remaining 1.800 cp at 174.261.000; selling 700 rounds, selling the rest releases exactly what is left.
    const s2 = await sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('700'), price: d('100000'), occurredOn: '2026-05-01' });
    expect(s2.costReleased.toFixed()).toBe('67768167');
    const s3 = await sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('1100'), price: d('100000'), occurredOn: '2026-06-01' });
    expect(s3.costReleased.toFixed()).toBe('106492833');
    expect((await lotsOf(db.sql, acc, 'FPT')).every((l) => l.remaining.isZero())).toBe(true);
    expect((await balanceOf(db.sql, acc, 'FPT', '2026-12-31')).toFixed()).toBe('0');
  });

  it('FIFO: the oldest lots go first, each at its own cost', async () => {
    const acc = await broker('TCBS FIFO');
    await setCostMethod(db.sql, acc, 'fifo');
    await threeBuys(acc);
    const s = await sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('1200'), price: d('120000'), fee: d('216000'), tax: d('144000'), occurredOn: '2026-04-01' });
    // 100.150.000 (lot 1) + 55.082.500 × 200/500 = 22.033.000 → 122.183.000; gain 21.817.000.
    expect(s).toMatchObject({ method: 'fifo' });
    expect(s.costReleased.toFixed()).toBe('122183000');
    expect(s.realised.toFixed()).toBe('21817000');
    expect((await lotsOf(db.sql, acc, 'FPT')).map((l) => [l.remaining.toFixed(), l.remainingCost.toFixed()])).toEqual([
      ['0', '0'],
      ['300', '33049500'],
      ['1500', '135202500'],
    ]);
  });

  it('the trading account holds open positions at cost and empties when everything is sold', async () => {
    // Both accounts above: the avg one is fully sold, the FIFO one holds 1.800 cp at 168.252.000.
    const t = trading();
    expect((await balanceOf(db.sql, t, 'FPT', '2026-12-31')).toFixed()).toBe('-1800');
    expect((await balanceOf(db.sql, t, 'VND', '2026-12-31')).toFixed()).toBe('168252000');
  });

  it('refuses selling more than held, or a sale paid into another currency than the lots', async () => {
    const acc = await broker('TCBS kiểm tra');
    await buy(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('10'), price: d('100000'), occurredOn: '2026-01-10' });
    await rejectsWith(sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('11'), price: d('1'), occurredOn: '2026-01-11' }), 'invalid_input');
    // A sale dated before the purchase cannot take that lot.
    await rejectsWith(sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('1'), price: d('1'), occurredOn: '2026-01-09' }), 'invalid_input');
    const usd = fx.acc('personal', 'Tài sản:Tiền:VIB USD').id;
    await rejectsWith(sell(db.sql, { accountId: acc, cashAccountId: usd, commodity: 'FPT', quantity: d('1'), price: d('1'), occurredOn: '2026-01-11' }), 'invalid_input');
  });

  it('reversing a sale restores the lots; a sold-from purchase and a reversal of a sale cannot be reversed', async () => {
    const acc = await broker('TCBS đảo');
    const b = await buy(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('100'), price: d('100000'), occurredOn: '2026-01-10' });
    const s = await sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('40'), price: d('110000'), occurredOn: '2026-01-20' });
    await rejectsWith(reverseTransaction(db.sql, b.transactionId), 'invalid_input');
    const r = await reverseTransaction(db.sql, s.transactionId);
    expect((await lotsOf(db.sql, acc, 'FPT'))[0]?.remaining.toFixed()).toBe('100');
    await rejectsWith(reverseTransaction(db.sql, r.id), 'invalid_input');
    // With the sale reversed, the purchase can go too.
    await reverseTransaction(db.sql, b.transactionId);
    expect(await lotsOf(db.sql, acc, 'FPT')).toEqual([]);
  });

  it('a position held before the ledger began is bought against the opening balance', async () => {
    const acc = await broker('TCBS đầu kỳ');
    const before = await balanceOf(db.sql, cash, 'VND', '2026-12-31');
    const b = await buy(db.sql, { accountId: acc, cashAccountId: { opening: 'VND' }, commodity: 'FPT', quantity: d('200'), price: d('90000'), fee: d('27000'), occurredOn: '2025-06-01' });
    expect(await lines(b.transactionId)).toEqual([
      [expect.any(String), 'FPT', '200'],
      ['Vốn chủ:Trung gian mua bán tài sản', 'FPT', '-200'],
      ['Vốn chủ:Trung gian mua bán tài sản', 'VND', '18027000'],
      ['Vốn chủ:Số dư đầu kỳ', 'VND', '-18027000'],
    ]);
    expect((await balanceOf(db.sql, cash, 'VND', '2026-12-31')).eq(before)).toBe(true);
    const s = await sell(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('200'), price: d('100000'), occurredOn: '2026-08-01' });
    expect(s.realised.toFixed()).toBe('1973000');
  });

  it('is idempotent with a key', async () => {
    const acc = await broker('TCBS khoá');
    const a = await buy(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('5'), price: d('100000'), occurredOn: '2026-01-10', key: 'b1' });
    const again = await buy(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'FPT', quantity: d('5'), price: d('100000'), occurredOn: '2026-01-10', key: 'b1' });
    expect(again).toEqual({ transactionId: a.transactionId, created: false, lotId: a.lotId });
    expect(await lotsOf(db.sql, acc, 'FPT')).toHaveLength(1);
  });

  it('values holdings at the latest price (manual wins), falling back to the trade price', async () => {
    const acc = await broker('TCBS định giá');
    await ensureInstrument(db.sql, { code: 'VNM', name: 'Vinamilk', kind: 'stock', quote: 'VND' });
    await buy(db.sql, { accountId: acc, cashAccountId: cash, commodity: 'VNM', quantity: d('100'), price: d('60000'), fee: d('9000'), occurredOn: '2026-07-01' });
    // Trade price only: 100 × 60.000; the fee shows as a loss against the cost (6.009.000).
    let nw = await netWorth(db.sql, { asOf: '2026-07-01', display: 'VND' });
    expect(nw.prices.find((p) => p.commodity === 'VNM')).toMatchObject({ source: 'trade', onDate: '2026-07-01' });
    await setManualPrice(db.sql, { commodity: 'VNM', onDate: '2026-07-03', price: d('65000') });
    nw = await netWorth(db.sql, { asOf: '2026-07-05', display: 'VND' });
    expect(nw.prices.find((p) => p.commodity === 'VNM')).toMatchObject({ source: 'manual', onDate: '2026-07-03', ageDays: 2 });
  });
});

describe('hand-valued assets', () => {
  it('revaluation books the difference against Vốn chủ:Đánh giá lại tài sản', async () => {
    const flat = await createAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Bất động sản').id, name: 'Căn hộ mẫu', subtype: 'property', currency: 'VND' });
    await setOpeningBalance(db.sql, { accountId: flat.id, amount: d('3000000000'), asOf: '2025-12-31' });
    const r = await revalue(db.sql, { accountId: flat.id, value: d('3200000000'), onDate: '2026-09-30' });
    expect(r).not.toBeNull();
    expect(await lines(r!.transactionId)).toEqual([
      [String(flat.id), 'VND', '200000000'],
      ['Vốn chủ:Đánh giá lại tài sản', 'VND', '-200000000'],
    ]);
    expect(await revalue(db.sql, { accountId: flat.id, value: d('3200000000'), onDate: '2026-10-31' })).toBeNull();
  });
});
