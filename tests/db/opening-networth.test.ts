import { beforeAll, describe, expect, it } from 'vitest';
import {
  Decimal,
  balanceOf,
  livePostingCounts,
  netWorth,
  recordTransaction,
  reverseTransaction,
  setManualRate,
  setOpeningBalance,
} from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const D = (s: string) => new Decimal(s);
const asOf = '2026-11-30';

describe('opening balances and net worth', () => {
  it('net worth with no foreign holdings needs no rate', async () => {
    await setOpeningBalance(db.sql, { accountId: fx.acc('personal', 'Tài sản:Tiền:Techcombank').id, amount: D('412380500'), asOf });
    const nw = await netWorth(db.sql, { asOf, display: 'VND' });
    expect(nw.netWorth.toFixed()).toBe('412380500');
  });

  it('net worth = total assets − total liabilities after opening balances in both books', async () => {
    const openings: [book: 'personal' | 'business', path: string, amount: string][] = [
      ['personal', 'Tài sản:Tiền:VIB VND', '187670000'],
      ['personal', 'Tài sản:Tiền:VIB USD', '9214.6'],
      ['personal', 'Tài sản:Tiền:Tiền mặt VND', '3500000.5'],
      ['personal', 'Nợ:Vay:Mua xe', '-650000000'],
      ['business', 'Tài sản:Số dư chờ rút:Payoneer', '12520.12345678'],
      ['business', 'Tài sản:Phải thu:Apple', '18900'],
    ];
    for (const [book, path, amount] of openings) {
      await setOpeningBalance(db.sql, { accountId: fx.acc(book, path).id, amount: D(amount), asOf });
    }
    await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2026-11-28', price: D('25400') });

    // VND: 412380500 + 187670000 + 3500000.5 = 603550500.5 ; USD assets: 9214.6 + 12520.12345678 + 18900
    const usdAssets = D('9214.6').plus('12520.12345678').plus('18900');
    const expectedAssetsVnd = D('603550500.5').plus(usdAssets.times(25400));
    const expectedLiabVnd = D('-650000000');

    const vnd = await netWorth(db.sql, { asOf, display: 'VND' });
    expect(vnd.assets.equals(expectedAssetsVnd)).toBe(true);
    expect(vnd.liabilities.equals(expectedLiabVnd)).toBe(true);
    expect(vnd.netWorth.equals(expectedAssetsVnd.minus(expectedLiabVnd.abs()))).toBe(true);
    expect(vnd.assetAccounts).toBe(6);
    expect(vnd.liabilityAccounts).toBe(1);

    const usd = await netWorth(db.sql, { asOf, display: 'USD' });
    const perVnd = D('1').div(25400); // conversion uses the inverse of the USD/VND quote
    const expectedAssetsUsd = D('603550500.5').times(perVnd).plus(usdAssets);
    expect(usd.assets.equals(expectedAssetsUsd)).toBe(true);
    expect(usd.netWorth.equals(usd.assets.plus(usd.liabilities))).toBe(true);
    expect(usd.netWorth.equals(expectedAssetsUsd.minus(D('650000000').times(perVnd)))).toBe(true);

    // The other side of each opening sits in each book's "Vốn chủ:Số dư đầu kỳ".
    const personalEquity = await balanceOf(db.sql, fx.acc('personal', 'Vốn chủ:Số dư đầu kỳ').id, 'VND', asOf);
    expect(personalEquity.toFixed()).toBe(D('412380500').plus('187670000').plus('3500000.5').minus('650000000').negated().toFixed());
    const businessEquity = await balanceOf(db.sql, fx.acc('business', 'Vốn chủ:Số dư đầu kỳ').id, 'USD', asOf);
    expect(businessEquity.toFixed()).toBe('-31420.12345678');
  });

  it('a cross-book withdrawal leaves net worth unchanged except for the fee', async () => {
    const before = await netWorth(db.sql, { asOf: '2026-12-02', display: 'USD' });
    await recordTransaction(db.sql, {
      bookId: fx.business.id,
      occurredOn: '2026-12-02',
      description: 'Rút Payoneer về VIB USD',
      source: 'test',
      postings: [
        { accountId: fx.acc('business', 'Tài sản:Số dư chờ rút:Payoneer').id, amount: '-8380', commodity: 'USD' },
        { accountId: fx.acc('business', 'Chi phí:Phí chuyển tiền:Payoneer').id, amount: '83.8', commodity: 'USD' },
        { accountId: fx.acc('business', 'Vốn chủ:Rút về Cá nhân').id, amount: '8296.2', commodity: 'USD' },
        { accountId: fx.acc('personal', 'Tài sản:Tiền:VIB USD').id, amount: '8296.2', commodity: 'USD' },
        { accountId: fx.acc('personal', 'Thu nhập:Rút từ Kinh doanh').id, amount: '-8296.2', commodity: 'USD' },
      ],
    });
    const after = await netWorth(db.sql, { asOf: '2026-12-02', display: 'USD' });
    expect(before.netWorth.minus(after.netWorth).toFixed()).toBe('83.8');
  });

  it('refuses a second live opening for the same account, allows it after reversing the first', async () => {
    const acc = fx.acc('personal', 'Tài sản:Tiền:LeoBank').id;
    const first = await setOpeningBalance(db.sql, { accountId: acc, amount: D('6540000'), asOf });
    await rejectsWith(setOpeningBalance(db.sql, { accountId: acc, amount: D('6000000'), asOf }), 'invalid_input');
    await reverseTransaction(db.sql, first.id);
    const second = await setOpeningBalance(db.sql, { accountId: acc, amount: D('6000000'), asOf });
    expect(second.created).toBe(true);
    expect((await balanceOf(db.sql, acc, 'VND', asOf)).toFixed()).toBe('6000000');
  });

  it('counts only live postings: an opening reversed by its pair no longer counts, so the form comes back', async () => {
    const acc = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    expect((await livePostingCounts(db.sql)).get(acc) ?? 0).toBe(0);

    const first = await setOpeningBalance(db.sql, { accountId: acc, amount: D('1250000'), asOf });
    expect((await livePostingCounts(db.sql)).get(acc)).toBe(1);

    await reverseTransaction(db.sql, first.id);
    expect((await livePostingCounts(db.sql)).get(acc) ?? 0).toBe(0);

    await setOpeningBalance(db.sql, { accountId: acc, amount: D('1200000'), asOf });
    expect((await livePostingCounts(db.sql)).get(acc)).toBe(1);
  });

  it('reports a missing rate instead of guessing', async () => {
    await db.admin`insert into wm_commodities (code, name, kind, decimals) values ('BTC', 'Bitcoin', 'crypto', 8)`;
    const btc = await setOpeningBalance(db.sql, {
      accountId: fx.acc('personal', 'Tài sản:Đầu tư:Crypto').id,
      amount: D('0.5'),
      commodity: 'BTC',
      asOf,
    });
    await rejectsWith(netWorth(db.sql, { asOf, display: 'VND' }), 'missing_rate');
    await reverseTransaction(db.sql, btc.id);
    await netWorth(db.sql, { asOf, display: 'VND' });
  });

  it('a manual rate wins over a provider rate on the same day; a later date wins overall', async () => {
    await db.sql`insert into wm_prices (commodity, quote, on_date, price, source) values ('USD', 'VND', '2026-11-29', 26000, 'provider')`;
    await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2026-11-29', price: D('25500') });
    const nw = await netWorth(db.sql, { asOf, display: 'VND' });
    expect(nw.rates[0]?.price.toFixed()).toBe('25500');
    expect(nw.rates[0]?.onDate).toBe('2026-11-29');
  });
});
