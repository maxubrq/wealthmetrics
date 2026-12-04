/**
 * Valuation (SPEC "Đầu tư và cập nhật giá", "Tách thay đổi tài sản ròng").
 *
 * A commodity c is priced in its quote currency Q(c) (FPT in VND, AAPL in USD); fiat is its own
 * quote at price 1. Its value in a display currency D is p(c,t) · X(Q,t), X the rate Q → D.
 * Prices are the latest on or before t; on one day manual > provider > trade. A commodity with no
 * price at all falls back to the average cost of the lots still held. Nothing here writes entries.
 *
 * PriceBook loads every price up to a date once, then answers synchronously: net worth and the
 * net-worth breakdown ask for many (commodity, date) pairs.
 */
import type { Tx } from '@/src/db/client';
import { Decimal, dec } from './money';
import type { IsoDate } from './types';

export type PriceSource = 'manual' | 'provider' | 'trade' | 'cost';

export interface CommodityInfo {
  code: string;
  name: string;
  kind: 'fiat' | 'stock' | 'etf' | 'fund' | 'bond' | 'crypto' | 'metal' | 'other';
  decimals: number;
  /** Quote currency of the price; null for fiat. */
  quote: string | null;
}

export interface PriceRow {
  commodity: string;
  quote: string;
  onDate: IsoDate;
  price: Decimal;
  source: Exclude<PriceSource, 'cost'>;
}

export interface Quote {
  /** Units of `quote` per unit of the commodity. */
  price: Decimal;
  quote: string;
  onDate: IsoDate;
  source: PriceSource;
}

/** Average cost of the lots still held at a date, as a price (the last fallback). */
export type CostFallback = (commodity: string, asOf: IsoDate) => Quote | null;

export interface UnitValue {
  /** Price in the commodity's quote currency (1 for fiat). */
  p: Decimal;
  /** Rate quote → display (1 when they are the same). */
  x: Decimal;
  /** p · x: one unit in the display currency. */
  value: Decimal;
  quote: string;
  /** The price used (null for fiat) and the rate used (null when quote = display). */
  price: Quote | null;
  rate: Quote | null;
}

const RANK: Record<PriceSource, number> = { manual: 0, provider: 1, trade: 2, cost: 3 };

export const daysBetween = (from: IsoDate, to: IsoDate): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export class PriceBook {
  /** "commodity|quote" → prices sorted by date, best source first within a day. */
  private readonly series = new Map<string, PriceRow[]>();

  constructor(
    readonly commodities: Map<string, CommodityInfo>,
    prices: PriceRow[],
    private readonly costFallback: CostFallback = () => null,
  ) {
    for (const r of prices) {
      const k = `${r.commodity}|${r.quote}`;
      const list = this.series.get(k) ?? [];
      list.push(r);
      this.series.set(k, list);
    }
    for (const list of this.series.values()) {
      list.sort((a, b) => a.onDate.localeCompare(b.onDate) || RANK[a.source] - RANK[b.source]);
    }
  }

  static async load(sql: Tx, upTo: IsoDate): Promise<PriceBook> {
    const [commodities, prices, cost] = await Promise.all([
      loadCommodities(sql),
      sql<{ commodity: string; quote: string; onDate: string; price: string; source: PriceRow['source'] }[]>`
        select commodity, quote, on_date as "onDate", price::text as price, source
        from wm_prices where on_date <= ${upTo}`,
      loadCostFallback(sql),
    ]);
    return new PriceBook(
      commodities,
      prices.map((r) => ({ ...r, price: dec(r.price) })),
      cost,
    );
  }

  info(code: string): CommodityInfo | undefined {
    return this.commodities.get(code);
  }

  isFiat(code: string): boolean {
    const c = this.commodities.get(code);
    return c ? c.kind === 'fiat' : true;
  }

  /** Latest price of `commodity` in `quote` on or before `asOf`; manual wins within a day. */
  latest(commodity: string, quote: string, asOf: IsoDate): Quote | null {
    const list = this.series.get(`${commodity}|${quote}`);
    if (!list || list.length === 0) return null;
    // Last day ≤ asOf, then the best source of that day.
    let lo = 0;
    let hi = list.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((list[mid]?.onDate ?? '') <= asOf) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (at < 0) return null;
    const day = list[at]?.onDate;
    while (at > 0 && list[at - 1]?.onDate === day) at--;
    const r = list[at];
    return r ? { price: r.price, quote: r.quote, onDate: r.onDate, source: r.source } : null;
  }

  /**
   * Rate that converts `from` into `to` at `asOf`: the direct quote or the inverse of the opposite
   * one, whichever is more recent (same as before phase 3a). Factor 1 when equal.
   */
  fx(from: string, to: string, asOf: IsoDate): { factor: Decimal; rate: Quote | null } | null {
    if (from === to) return { factor: new Decimal(1), rate: null };
    const direct = this.latest(from, to, asOf);
    const inverse = this.latest(to, from, asOf);
    if (direct && (!inverse || direct.onDate >= inverse.onDate)) return { factor: direct.price, rate: direct };
    if (inverse) return { factor: new Decimal(1).div(inverse.price), rate: inverse };
    return null;
  }

  /** Price of a commodity in its own quote currency; 1 for fiat. Null when nothing is known. */
  native(code: string, asOf: IsoDate): Quote | null {
    const info = this.commodities.get(code);
    if (!info || info.kind === 'fiat') return { price: new Decimal(1), quote: code, onDate: asOf, source: 'manual' };
    if (info.quote) {
      const q = this.latest(code, info.quote, asOf);
      if (q) return q;
    }
    return this.costFallback(code, asOf);
  }

  /** Value of one unit of `code` in `display`, with the price and rate used. Null when unknown. */
  unit(code: string, display: string, asOf: IsoDate): UnitValue | null {
    const fiat = this.isFiat(code);
    const price = this.native(code, asOf);
    if (!price) return null;
    const conv = this.fx(price.quote, display, asOf);
    if (!conv) return null;
    return {
      p: price.price,
      x: conv.factor,
      value: price.price.times(conv.factor),
      quote: price.quote,
      price: fiat ? null : price,
      rate: conv.rate,
    };
  }
}

export async function loadCommodities(sql: Tx): Promise<Map<string, CommodityInfo>> {
  const rows = await sql<CommodityInfo[]>`
    select code, name, kind, decimals, quote from wm_commodities`;
  return new Map(rows.map((r) => [r.code, r]));
}

/**
 * Average cost of what is still held, per commodity, at a date: lots bought on or before it, minus
 * what sales on or before it took. Lots and sales whose entry was reversed do not count.
 */
async function loadCostFallback(sql: Tx): Promise<CostFallback> {
  const lots = await sql<{ id: number; commodity: string; costCommodity: string; on: string; quantity: string; cost: string }[]>`
    select l.id, l.commodity, l.cost_commodity as "costCommodity", l.acquired_on::text as "on",
           l.quantity::text as quantity, l.cost::text as cost
    from wm_lots l
    where not exists (select 1 from wm_transactions r where r.reverses_id = l.transaction_id and r.status = 'posted')`;
  if (lots.length === 0) return () => null;
  const disposals = await sql<{ lotId: number; on: string; quantity: string; cost: string }[]>`
    select d.lot_id as "lotId", t.occurred_on::text as "on", d.quantity::text as quantity, d.cost::text as cost
    from wm_lot_disposals d join wm_transactions t on t.id = d.transaction_id
    where t.status = 'posted'
      and not exists (select 1 from wm_transactions r where r.reverses_id = t.id and r.status = 'posted')`;
  return (commodity, asOf) => {
    let qty = new Decimal(0);
    let cost = new Decimal(0);
    let quote: string | null = null;
    for (const l of lots) {
      if (l.commodity !== commodity || l.on > asOf) continue;
      quote = l.costCommodity;
      qty = qty.plus(l.quantity);
      cost = cost.plus(l.cost);
      for (const d of disposals) {
        if (d.lotId !== l.id || d.on > asOf) continue;
        qty = qty.minus(d.quantity);
        cost = cost.minus(d.cost);
      }
    }
    if (!quote || qty.lte(0)) return null;
    return { price: cost.div(qty), quote, onDate: asOf, source: 'cost' };
  };
}
