/**
 * The price job (SPEC "Đầu tư và cập nhật giá"): exchange rates every run, other groups when their
 * last success is more than 7 days old (or when forced from the "Cập nhật giá" button). Each group
 * tries its sources in order; a commodity no source can price keeps its old price and is logged.
 * Nothing here throws on a bad source: the job reports, the pages keep reading the database.
 */
import type { Sql } from '@/src/db/client';
import { lastPriceFetches, logPriceFetch, recordProviderPrices } from '@/src/ledger/prices';
import type { IsoDate } from '@/src/ledger/types';
import {
  type Fetch,
  type Found,
  type Wanted,
  fetchAlphaVantage,
  fetchCoinGecko,
  fetchErApi,
  fetchFmarket,
  fetchPnj,
  fetchSjc,
  fetchStooq,
  fetchTcbs,
  fetchVcb,
  fetchVndirect,
  fetchVps,
  fetchYahoo,
} from './sources';

export const PROVIDER_GROUPS = ['vn-stock', 'intl-stock', 'fund', 'gold', 'crypto'] as const;
export type ProviderGroup = (typeof PROVIDER_GROUPS)[number];

interface Ctx {
  fetch: Fetch;
  today: IsoDate;
  alphaVantageKey?: string;
}

type Source = { name: string; run: (ctx: Ctx, wanted: Wanted[]) => Promise<Found[]> };

const CHAINS: Record<ProviderGroup, Source[]> = {
  'vn-stock': [
    { name: 'vps', run: (c, w) => fetchVps(c.fetch, w, c.today) },
    { name: 'vndirect', run: (c, w) => fetchVndirect(c.fetch, w) },
    { name: 'tcbs', run: (c, w) => fetchTcbs(c.fetch, w) },
  ],
  'intl-stock': [
    { name: 'yahoo', run: (c, w) => fetchYahoo(c.fetch, w) },
    { name: 'stooq', run: (c, w) => fetchStooq(c.fetch, w) },
    { name: 'alphavantage', run: (c, w) => fetchAlphaVantage(c.fetch, w, c.alphaVantageKey) },
  ],
  fund: [{ name: 'fmarket', run: (c, w) => fetchFmarket(c.fetch, w, c.today) }],
  gold: [
    { name: 'sjc', run: (c, w) => fetchSjc(c.fetch, w, c.today) },
    { name: 'pnj', run: (c, w) => fetchPnj(c.fetch, w, c.today) },
  ],
  crypto: [{ name: 'coingecko', run: (c, w) => fetchCoinGecko(c.fetch, w) }],
};

const FX_CHAIN = [
  { name: 'vcb', run: (c: Ctx, cur: string[]) => fetchVcb(c.fetch, cur) },
  { name: 'er-api', run: (c: Ctx, cur: string[]) => fetchErApi(c.fetch, cur) },
];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const WEEK_MS = 7 * 86_400_000;

export interface PriceRunResult {
  fx: { provider: string | null; rows: number; error: string | null };
  items: { commodity: string; group: ProviderGroup; provider: string | null; ok: boolean; skipped?: boolean; error?: string }[];
}

export async function runPriceUpdate(
  sql: Sql,
  opts: { today: IsoDate; fetch?: Fetch; alphaVantageKey?: string; force?: boolean; now?: Date },
): Promise<PriceRunResult> {
  const ctx: Ctx = { fetch: opts.fetch ?? globalThis.fetch, today: opts.today, alphaVantageKey: opts.alphaVantageKey };
  const now = opts.now ?? new Date();

  // Exchange rates: every foreign currency in use, against VND.
  const currencies = (await sql<{ code: string }[]>`select code from wm_commodities where kind = 'fiat' and code <> 'VND' order by code`).map((r) => r.code);
  const fx: PriceRunResult['fx'] = { provider: null, rows: 0, error: null };
  if (currencies.length > 0) {
    for (const s of FX_CHAIN) {
      try {
        const found = await s.run(ctx, currencies);
        const rows = await recordProviderPrices(sql, found);
        await logPriceFetch(sql, { provider: s.name, commodity: null, ok: true, rows });
        Object.assign(fx, { provider: s.name, rows, error: null });
        break;
      } catch (e) {
        fx.error = message(e);
        await logPriceFetch(sql, { provider: s.name, commodity: null, ok: false, rows: 0, error: fx.error });
      }
    }
  }

  const instruments = await sql<{ code: string; quote: string; unit: string | null; group: ProviderGroup; symbol: string | null }[]>`
    select code, quote, unit, price_provider as group, provider_symbol as symbol
    from wm_commodities where kind <> 'fiat' and price_provider is not null and quote is not null order by code`;
  const lastOk = new Map((await lastPriceFetches(sql)).filter((f) => f.ok && f.commodity).map((f) => [f.commodity ?? '', f.at]));

  const items: PriceRunResult['items'] = [];
  for (const group of PROVIDER_GROUPS) {
    const all = instruments.filter((i) => i.group === group);
    const due = all.filter((i) => {
      const at = lastOk.get(i.code);
      const fresh = at && now.getTime() - at.getTime() < WEEK_MS;
      if (fresh && !opts.force) items.push({ commodity: i.code, group, provider: null, ok: true, skipped: true });
      return !fresh || opts.force;
    });
    let missing: Wanted[] = due.map((i) => ({ code: i.code, symbol: i.symbol || i.code, quote: i.quote, unit: i.unit }));
    let lastError = '';
    let lastSource: string | null = null;
    for (const s of CHAINS[group]) {
      if (missing.length === 0) break;
      lastSource = s.name;
      try {
        const found = (await s.run(ctx, missing)).filter((f) => missing.some((w) => w.code === f.commodity));
        await recordProviderPrices(sql, found);
        for (const f of found) {
          await logPriceFetch(sql, { provider: s.name, commodity: f.commodity, ok: true, rows: 1 });
          items.push({ commodity: f.commodity, group, provider: s.name, ok: true });
        }
        missing = missing.filter((w) => !found.some((f) => f.commodity === w.code));
        if (missing.length > 0) lastError = `${s.name}: không có giá cho ${missing.map((w) => w.symbol).join(', ')}`;
      } catch (e) {
        lastError = `${s.name}: ${message(e)}`;
      }
    }
    for (const w of missing) {
      await logPriceFetch(sql, { provider: lastSource ?? group, commodity: w.code, ok: false, rows: 0, error: lastError });
      items.push({ commodity: w.code, group, provider: null, ok: false, error: lastError });
    }
  }
  return { fx, items };
}
