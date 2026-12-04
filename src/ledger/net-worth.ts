import type { Tx } from '@/src/db/client';
import { balances } from './balances';
import { LedgerError } from './errors';
import { Decimal } from './money';
import type { Rate } from './prices';
import type { IsoDate } from './types';
import { daysBetween, PriceBook, type Quote } from './valuation';

export interface PriceUsed {
  commodity: string;
  quote: string;
  onDate: IsoDate;
  source: Quote['source'];
  /** Days between the price and `asOf`: 0 is today's price, more is an older one still in use. */
  ageDays: number;
}

export interface NetWorth {
  asOf: IsoDate;
  display: string;
  /** Sum of asset balances, converted. */
  assets: Decimal;
  /** Sum of liability balances, converted. Negative (liabilities carry a credit sign). */
  liabilities: Decimal;
  /** assets + liabilities, i.e. total assets − total debt. */
  netWorth: Decimal;
  /** Unconverted totals per commodity. */
  byCommodity: { commodity: string; assets: Decimal; liabilities: Decimal }[];
  /** Exchange rates used, one per currency other than `display` (stocks priced in USD included). */
  rates: Rate[];
  /** Prices used for non-fiat commodities (stocks, funds, gold, bonds, crypto). */
  prices: PriceUsed[];
  /** Asset and liability accounts with a non-zero balance. */
  assetAccounts: number;
  liabilityAccounts: number;
}

/**
 * Consolidated net worth over both books at the end of `asOf`, shown in `display`.
 * Quantities come from posted entries only; each commodity is valued at its latest price on or
 * before `asOf`, converted through its quote currency (AAPL → USD → VND). Interest accrued since
 * the last accrual entry is not included (SPEC: net worth counts what is booked).
 * The withdrawal pair (Vốn chủ:Rút về Cá nhân / Thu nhập:Rút từ Kinh doanh) lives in equity and
 * income, so it never enters this sum; money moved between books is counted once.
 * A commodity that cannot be valued raises `missing_rate`: the number is not guessed.
 */
export async function netWorth(
  sql: Tx,
  opts: { asOf: IsoDate; display: string; prices?: PriceBook },
): Promise<NetWorth> {
  const rows = await sql<{ accountId: number; type: 'asset' | 'liability' }[]>`
    select id as "accountId", type from wm_accounts where type in ('asset', 'liability')`;
  const typeOf = new Map(rows.map((r) => [r.accountId, r.type]));
  const bal = (await balances(sql, { asOf: opts.asOf })).filter((b) => typeOf.has(b.accountId));
  const book = opts.prices ?? (await PriceBook.load(sql, opts.asOf));

  const per = new Map<string, { assets: Decimal; liabilities: Decimal }>();
  const assetIds = new Set<number>();
  const liabilityIds = new Set<number>();
  for (const b of bal) {
    const t = per.get(b.commodity) ?? { assets: new Decimal(0), liabilities: new Decimal(0) };
    if (typeOf.get(b.accountId) === 'asset') {
      t.assets = t.assets.plus(b.amount);
      assetIds.add(b.accountId);
    } else {
      t.liabilities = t.liabilities.plus(b.amount);
      liabilityIds.add(b.accountId);
    }
    per.set(b.commodity, t);
  }

  let assets = new Decimal(0);
  let liabilities = new Decimal(0);
  const rates = new Map<string, Rate>();
  const prices: PriceUsed[] = [];
  for (const [commodity, t] of per) {
    const u = book.unit(commodity, opts.display, opts.asOf);
    if (!u) {
      const what = book.isFiat(commodity) ? `tỷ giá ${commodity}/${opts.display}` : `giá ${commodity}`;
      throw new LedgerError('missing_rate', `chưa có ${what} đến ngày ${opts.asOf}`);
    }
    if (u.price) {
      prices.push({
        commodity,
        quote: u.price.quote,
        onDate: u.price.onDate,
        source: u.price.source,
        ageDays: daysBetween(u.price.onDate, opts.asOf),
      });
    }
    if (u.rate && !rates.has(u.quote)) {
      const r = u.rate;
      const commodityOfRate = r.quote === opts.display ? u.quote : opts.display;
      rates.set(u.quote, {
        price: r.price,
        commodity: commodityOfRate,
        quote: r.quote,
        onDate: r.onDate,
        source: r.source === 'cost' ? 'trade' : r.source,
      });
    }
    assets = assets.plus(t.assets.times(u.value));
    liabilities = liabilities.plus(t.liabilities.times(u.value));
  }

  return {
    asOf: opts.asOf,
    display: opts.display,
    assets,
    liabilities,
    netWorth: assets.plus(liabilities),
    byCommodity: [...per].map(([commodity, t]) => ({ commodity, ...t })),
    rates: [...rates.values()],
    prices,
    assetAccounts: assetIds.size,
    liabilityAccounts: liabilityIds.size,
  };
}

export const STALE_RATE_DAYS = 3;
export const STALE_PRICE_DAYS = 10;

export interface StalePrice {
  commodity: string;
  quote: string;
  onDate: IsoDate;
  ageDays: number;
  kind: 'rate' | 'price';
}

/** Prices in use that are older than SPEC allows: rates over 3 days, other prices over 10. */
export function stalePrices(nw: NetWorth): StalePrice[] {
  const out: StalePrice[] = [];
  for (const r of nw.rates) {
    const ageDays = daysBetween(r.onDate, nw.asOf);
    if (ageDays > STALE_RATE_DAYS) out.push({ commodity: r.commodity, quote: r.quote, onDate: r.onDate, ageDays, kind: 'rate' });
  }
  for (const p of nw.prices) {
    if (p.ageDays > STALE_PRICE_DAYS) out.push({ commodity: p.commodity, quote: p.quote, onDate: p.onDate, ageDays: p.ageDays, kind: 'price' });
  }
  return out;
}
