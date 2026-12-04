import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, Decimal, type Delta, PriceBook, splitChange, type CommodityInfo, type PriceRow } from '@/src/ledger';

/**
 * Property: for any holdings, prices, exchange rates and entries (synthetic), the three parts add up
 * to NW(to) − NW(from) exactly before rounding, and to the displayed change after it. With nothing
 * foreign, the FX part is exactly zero.
 */
const info = (code: string, kind: CommodityInfo['kind'], quote: string | null, decimals: number): [string, CommodityInfo] => [code, { code, name: code, kind, quote, decimals }];
const COMMODITIES = new Map<string, CommodityInfo>([
  info('VND', 'fiat', null, 0),
  info('USD', 'fiat', null, 2),
  info('FPT', 'stock', 'VND', 0),
  info('FUND', 'fund', 'VND', 4),
  info('SJC', 'metal', 'VND', 4),
  info('AAPL', 'stock', 'USD', 4),
  info('BTC', 'crypto', 'USD', 8),
]);
const ASSETS = ['FPT', 'FUND', 'SJC', 'AAPL', 'BTC'] as const;
const FROM = '2026-01-01';
const DAYS = 20;
const day = (i: number) => addDays(FROM, i);
const quoteOf = (c: string) => COMMODITIES.get(c)?.quote ?? c;

const money = (max: number, dp: number) => fc.integer({ min: 1, max }).map((n) => new Decimal(n).div(10 ** dp));
const pricePath = (lo: number, hi: number, dp: number) => fc.array(fc.integer({ min: lo, max: hi }), { minLength: DAYS + 1, maxLength: DAYS + 1 }).map((xs) => xs.map((x) => new Decimal(x).div(10 ** dp)));

type Event =
  | { t: 'income'; day: number; cur: 'VND' | 'USD'; amount: Decimal }
  | { t: 'expense'; day: number; cur: 'VND' | 'USD'; amount: Decimal }
  | { t: 'buy'; day: number; asset: (typeof ASSETS)[number]; qty: Decimal; fee: Decimal }
  | { t: 'exchange'; day: number; usd: Decimal; rateBp: number }
  | { t: 'revalue'; day: number; amount: Decimal }
  | { t: 'accrual'; day: number; amount: Decimal };

const event: fc.Arbitrary<Event> = fc.oneof(
  fc.record({ t: fc.constant('income' as const), day: fc.integer({ min: 1, max: DAYS }), cur: fc.constantFrom('VND' as const, 'USD' as const), amount: money(5_000_000_00, 2) }),
  fc.record({ t: fc.constant('expense' as const), day: fc.integer({ min: 1, max: DAYS }), cur: fc.constantFrom('VND' as const, 'USD' as const), amount: money(1_000_000_00, 2) }),
  fc.record({ t: fc.constant('buy' as const), day: fc.integer({ min: 1, max: DAYS }), asset: fc.constantFrom(...ASSETS), qty: money(1_000_000, 4), fee: money(100_000, 0) }),
  fc.record({ t: fc.constant('exchange' as const), day: fc.integer({ min: 1, max: DAYS }), usd: money(100_000, 2), rateBp: fc.integer({ min: -300, max: 300 }) }),
  fc.record({ t: fc.constant('revalue' as const), day: fc.integer({ min: 1, max: DAYS }), amount: money(1_000_000_000, 0) }),
  fc.record({ t: fc.constant('accrual' as const), day: fc.integer({ min: 1, max: DAYS }), amount: money(10_000_000, 0) }),
);

const scenario = fc.record({
  usdVnd: pricePath(24_000, 27_000, 0),
  fpt: pricePath(80_000, 130_000, 0),
  fund: pricePath(10_000_0000, 30_000_0000, 4),
  sjc: pricePath(70_000_000, 90_000_000, 0),
  aapl: pricePath(150_0000, 250_0000, 4),
  btc: pricePath(50_000_00, 120_000_00, 2),
  opening: fc.record({ VND: money(5_000_000_000, 0), USD: money(10_000_00, 2), FPT: money(5_000, 0), FUND: money(100_0000, 4), SJC: money(5_0000, 4), AAPL: money(50_0000, 4), BTC: money(1_00000000, 8) }),
  events: fc.array(event, { maxLength: 25 }),
  to: fc.integer({ min: 0, max: DAYS }),
});

type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

function build(s: Scenario, onlyVnd: boolean) {
  const prices: PriceRow[] = [];
  const series: [string, string, Decimal[]][] = [
    ['USD', 'VND', s.usdVnd],
    ['FPT', 'VND', s.fpt],
    ['FUND', 'VND', s.fund],
    ['SJC', 'VND', s.sjc],
    ['AAPL', 'USD', s.aapl],
    ['BTC', 'USD', s.btc],
  ];
  for (const [c, q, xs] of series) xs.forEach((p, i) => prices.push({ commodity: c, quote: q, onDate: day(i), price: p, source: 'provider' }));
  const book = new PriceBook(COMMODITIES, prices);
  const unit = (c: string, i: number) => book.unit(c, 'VND', day(i))?.p ?? new Decimal(0);

  const keep = (c: string) => !onlyVnd || quoteOf(c) === 'VND';
  const opening = Object.entries(s.opening).filter(([c]) => keep(c)).map(([commodity, amount]) => ({ commodity, amount }));
  const deltas: Delta[] = [];
  const add = (i: number, commodity: string, kind: Delta['kind'], amount: Decimal) => deltas.push({ on: day(i), commodity, kind, amount });
  for (const e of s.events) {
    if (e.day > s.to) continue;
    switch (e.t) {
      case 'income':
      case 'expense': {
        if (!keep(e.cur)) break;
        const amt = (e.cur === 'VND' ? e.amount.times(100).round() : e.amount).times(e.t === 'income' ? 1 : -1);
        add(e.day, e.cur, 'hold', amt);
        add(e.day, e.cur, 'savings', amt.neg());
        break;
      }
      case 'buy': {
        if (!keep(e.asset)) break;
        const q = quoteOf(e.asset);
        const cost = e.qty.times(unit(e.asset, e.day)).toDecimalPlaces(COMMODITIES.get(q)?.decimals ?? 0).plus(q === 'VND' ? e.fee : e.fee.div(25_000).toDecimalPlaces(2));
        add(e.day, e.asset, 'hold', e.qty);
        add(e.day, e.asset, 'price', e.qty.neg());
        add(e.day, q, 'price', cost);
        add(e.day, q, 'hold', cost.neg());
        break;
      }
      case 'exchange': {
        if (onlyVnd) break;
        // Sell USD at the day's rate ± a spread: the difference is FX.
        const vnd = e.usd.times(unit('USD', e.day).times(10_000 + e.rateBp).div(10_000)).round();
        add(e.day, 'USD', 'hold', e.usd.neg());
        add(e.day, 'USD', 'fx', e.usd);
        add(e.day, 'VND', 'hold', vnd);
        add(e.day, 'VND', 'fx', vnd.neg());
        break;
      }
      case 'revalue':
      case 'accrual':
        add(e.day, 'VND', 'hold', e.amount);
        add(e.day, 'VND', e.t === 'revalue' ? 'price' : 'savings', e.amount.neg());
        break;
    }
  }
  deltas.sort((a, b) => a.on.localeCompare(b.on));
  return { book, opening, deltas };
}

describe('net worth decomposition (property)', () => {
  it('the parts add up to the change, to the đồng', () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { book, opening, deltas } = build(s, false);
        const to = day(s.to);
        const { start, end, parts } = splitChange(book, 'VND', FROM, to, opening, deltas);
        const exact = parts.savings.plus(parts.price).plus(parts.fx);
        expect(exact.minus(end.minus(start)).abs().lt('1e-30')).toBe(true);
        // As displayed: rounded savings and FX, price takes the rest; within a đồng of its exact value.
        const change = end.round().minus(start.round());
        const price = change.minus(parts.savings.round()).minus(parts.fx.round());
        expect(price.minus(parts.price).abs().lte(2)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('with only VND-priced holdings, FX is exactly zero', () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { book, opening, deltas } = build(s, true);
        const { parts } = splitChange(book, 'VND', FROM, day(s.to), opening, deltas);
        expect(parts.fx.isZero()).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('shown in USD: the parts still add up to the cent', () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const { book, opening, deltas } = build(s, false);
        const { start, end, parts } = splitChange(book, 'USD', FROM, day(s.to), opening, deltas);
        expect(parts.savings.plus(parts.price).plus(parts.fx).minus(end.minus(start)).abs().lt('1e-30')).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
