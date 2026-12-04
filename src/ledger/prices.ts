import type { Tx } from '@/src/db/client';
import { LedgerError } from './errors';
import { Decimal, dec, toDb } from './money';
import type { IsoDate } from './types';

export interface Rate {
  /** Units of `quote` per one unit of `commodity`. */
  price: Decimal;
  commodity: string;
  quote: string;
  onDate: IsoDate;
  source: 'manual' | 'provider' | 'trade';
}

/** Record a manually entered price (e.g. USD in VND). Re-entering the same day replaces it. */
export async function setManualRate(
  sql: Tx,
  input: { commodity: string; quote: string; onDate: IsoDate; price: Decimal },
): Promise<void> {
  if (input.price.lte(0)) throw new LedgerError('invalid_input', 'tỷ giá phải lớn hơn 0');
  if (input.commodity === input.quote) throw new LedgerError('invalid_input', 'hai loại tiền trùng nhau');
  await sql`
    insert into wm_prices (commodity, quote, on_date, price, source)
    values (${input.commodity}, ${input.quote}, ${input.onDate}, ${toDb(input.price)}, 'manual')
    on conflict (commodity, quote, on_date, source)
    do update set price = excluded.price, fetched_at = now()`;
}

/**
 * Latest price on or before `asOf`. On the same day manual > provider > trade.
 * Returns null when there is none; never guesses.
 */
export async function getRate(sql: Tx, commodity: string, quote: string, asOf: IsoDate): Promise<Rate | null> {
  const [row] = await sql<{ price: string; onDate: string; source: Rate['source'] }[]>`
    select price::text as price, on_date as "onDate", source from wm_prices
    where commodity = ${commodity} and quote = ${quote} and on_date <= ${asOf}
    order by on_date desc, case source when 'manual' then 0 when 'provider' then 1 else 2 end
    limit 1`;
  return row ? { price: dec(row.price), commodity, quote, onDate: row.onDate, source: row.source } : null;
}

/**
 * Factor that converts an amount of `from` into `to`, using a direct quote or the inverse of the
 * opposite quote, whichever is more recent. Null when neither exists.
 */
export async function conversionFactor(
  sql: Tx,
  from: string,
  to: string,
  asOf: IsoDate,
): Promise<{ factor: Decimal; rate: Rate } | null> {
  if (from === to) return null;
  const direct = await getRate(sql, from, to, asOf);
  const inverse = await getRate(sql, to, from, asOf);
  if (direct && (!inverse || direct.onDate >= inverse.onDate)) return { factor: direct.price, rate: direct };
  if (inverse) return { factor: new Decimal(1).div(inverse.price), rate: inverse };
  return null;
}

/** Prices from an automatic source (source 'provider'); a manual price the same day still wins. */
export async function recordProviderPrices(
  sql: Tx,
  rows: { commodity: string; quote: string; onDate: IsoDate; price: Decimal }[],
): Promise<number> {
  let n = 0;
  for (const r of rows) {
    if (r.price.lte(0) || r.commodity === r.quote) continue;
    await sql`
      insert into wm_prices (commodity, quote, on_date, price, source)
      values (${r.commodity}, ${r.quote}, ${r.onDate}, ${toDb(r.price.toDecimalPlaces(8))}, 'provider')
      on conflict (commodity, quote, on_date, source) do update set price = excluded.price, fetched_at = now()`;
    n++;
  }
  return n;
}

/** One line of the price-source log (append-only). */
export async function logPriceFetch(
  sql: Tx,
  entry: { provider: string; commodity: string | null; ok: boolean; rows: number; error?: string | null },
): Promise<void> {
  await sql`
    insert into wm_price_fetches (provider, commodity, ok, rows, error)
    values (${entry.provider}, ${entry.commodity}, ${entry.ok}, ${entry.rows}, ${entry.error?.slice(0, 500) ?? null})`;
}

/** Last successful fetch per commodity (null key: exchange rates as a group). */
export async function lastPriceFetches(sql: Tx): Promise<{ provider: string; commodity: string | null; at: Date; ok: boolean; error: string | null }[]> {
  return sql`
    select distinct on (coalesce(commodity, ''), ok) provider, commodity, at, ok, error
    from wm_price_fetches order by coalesce(commodity, ''), ok, at desc`;
}
