/**
 * Price sources (SPEC "Đầu tư và cập nhật giá"). Each source is a pure `parse` from the response
 * body to prices, and a `fetch` that builds the request; `fetch` is injected so tests never touch
 * the network. Unofficial sources can change shape without notice: a parse that finds nothing
 * usable throws, and the runner moves on to the next source and keeps the old price.
 */
import { Decimal } from '@/src/ledger/money';
import type { IsoDate } from '@/src/ledger/types';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Found {
  /** Our commodity code. */
  commodity: string;
  quote: string;
  onDate: IsoDate;
  price: Decimal;
}

export interface Wanted {
  code: string;
  /** Symbol at the source (FPT, AAPL, bitcoin, SJC, DCDS). */
  symbol: string;
  quote: string;
  /** For gold: 'chỉ' prices per chỉ, anything else per lượng. */
  unit: string | null;
}

export class SourceError extends Error {}

const num = (s: unknown): Decimal => {
  const t = typeof s === 'number' ? String(s) : typeof s === 'string' ? s.replace(/,/g, '').trim() : '';
  if (!/^\d+(\.\d+)?$/.test(t)) throw new SourceError(`giá không hợp lệ: ${String(s).slice(0, 30)}`);
  const d = new Decimal(t);
  if (d.lte(0)) throw new SourceError('giá bằng 0');
  return d;
};

const vnDate = (unixSeconds: number): IsoDate => new Date((unixSeconds + 7 * 3600) * 1000).toISOString().slice(0, 10);

const TIMEOUT = 15_000;
const HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; wealthmetrics)', accept: '*/*' };

async function get(fetch: Fetch, url: string, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, { ...init, headers: { ...HEADERS, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new SourceError(`HTTP ${res.status}`);
  return res.text();
}

const json = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    throw new SourceError('phản hồi không phải JSON (có thể bị chặn)');
  }
};

// ── Exchange rates ──────────────────────────────────────────────────────────────────────────

/** Vietcombank XML: "mua chuyển khoản" (Transfer) for each currency asked, against VND. */
export function parseVcb(body: string, currencies: string[]): Found[] {
  const m = /<DateTime>(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(body);
  if (!m) throw new SourceError('thiếu ngày');
  const onDate = `${m[3]}-${(m[1] ?? '').padStart(2, '0')}-${(m[2] ?? '').padStart(2, '0')}`;
  const out: Found[] = [];
  for (const c of currencies) {
    const r = new RegExp(`<Exrate CurrencyCode="${c}"[^>]*Transfer="([^"]+)"`).exec(body);
    if (r && r[1] && r[1].trim() !== '-') out.push({ commodity: c, quote: 'VND', onDate, price: num(r[1]) });
  }
  if (out.length === 0) throw new SourceError('không thấy tỷ giá');
  return out;
}

export const fetchVcb = async (fetch: Fetch, currencies: string[]) =>
  parseVcb(await get(fetch, 'https://portal.vietcombank.com.vn/Usercontrols/TVPortal.TyGia/pXML.aspx'), currencies);

/** open.er-api.com: VND per unit of each currency, through its USD table. */
export function parseErApi(body: string, currencies: string[]): Found[] {
  const j = json(body) as { result?: string; time_last_update_unix?: number; rates?: Record<string, number> };
  if (j.result !== 'success' || !j.rates || !j.time_last_update_unix) throw new SourceError('phản hồi lỗi');
  const vnd = j.rates.VND;
  if (!vnd) throw new SourceError('thiếu VND');
  const onDate = vnDate(j.time_last_update_unix);
  const out: Found[] = [];
  for (const c of currencies) {
    const per = j.rates[c];
    if (per) out.push({ commodity: c, quote: 'VND', onDate, price: num(vnd).div(num(per)).toDecimalPlaces(4) });
  }
  if (out.length === 0) throw new SourceError('không thấy tỷ giá');
  return out;
}

export const fetchErApi = async (fetch: Fetch, currencies: string[]) => parseErApi(await get(fetch, 'https://open.er-api.com/v6/latest/USD'), currencies);

// ── Vietnamese stocks and listed ETFs (prices in VND) ───────────────────────────────────────

/** VPS: lastPrice in thousand VND (reference price when nothing traded yet). */
export function parseVps(body: string, wanted: Wanted[], today: IsoDate): Found[] {
  const rows = json(body);
  if (!Array.isArray(rows)) throw new SourceError('phản hồi lạ');
  const out: Found[] = [];
  for (const w of wanted) {
    const r = rows.find((x: { sym?: string }) => x.sym === w.symbol) as { lastPrice?: number; r?: number } | undefined;
    if (!r) continue;
    const p = r.lastPrice && r.lastPrice > 0 ? r.lastPrice : r.r;
    out.push({ commodity: w.code, quote: 'VND', onDate: today, price: num(p).times(1000) });
  }
  return out;
}

export const fetchVps = async (fetch: Fetch, wanted: Wanted[], today: IsoDate) =>
  parseVps(await get(fetch, `https://bgapidatafeed.vps.com.vn/getliststockdata/${wanted.map((w) => encodeURIComponent(w.symbol)).join(',')}`), wanted, today);

/** VNDirect: latest close, in thousand VND. One symbol per request. */
export function parseVndirect(body: string, w: Wanted): Found[] {
  const j = json(body) as { data?: { code?: string; date?: string; close?: number }[] };
  const r = j.data?.[0];
  if (!r || r.code !== w.symbol || !r.date) throw new SourceError('không có giá');
  return [{ commodity: w.code, quote: 'VND', onDate: r.date, price: num(r.close).times(1000) }];
}

export async function fetchVndirect(fetch: Fetch, wanted: Wanted[]): Promise<Found[]> {
  const out: Found[] = [];
  for (const w of wanted) {
    out.push(...parseVndirect(await get(fetch, `https://finfo-api.vndirect.com.vn/v4/stock_prices?sort=date&q=code:${encodeURIComponent(w.symbol)}&size=1&page=1`), w));
  }
  return out;
}

/** TCBS: daily bars, close in VND. */
export function parseTcbs(body: string, w: Wanted): Found[] {
  const j = json(body) as { data?: { close?: number; tradingDate?: string }[] };
  const r = j.data?.at(-1);
  if (!r?.tradingDate) throw new SourceError('không có giá');
  return [{ commodity: w.code, quote: 'VND', onDate: r.tradingDate.slice(0, 10), price: num(r.close) }];
}

export async function fetchTcbs(fetch: Fetch, wanted: Wanted[]): Promise<Found[]> {
  const out: Found[] = [];
  const to = Math.floor(Date.now() / 1000);
  for (const w of wanted) {
    out.push(...parseTcbs(await get(fetch, `https://apipubaws.tcbs.com.vn/stock-insight/v1/stock/bars-long-term?ticker=${encodeURIComponent(w.symbol)}&type=stock&resolution=D&countBack=5&to=${to}`), w));
  }
  return out;
}

// ── International stocks (prices in their quote currency, usually USD) ──────────────────────

export function parseYahoo(body: string, w: Wanted): Found[] {
  const j = json(body) as { chart?: { result?: { meta?: { currency?: string; regularMarketPrice?: number; regularMarketTime?: number; gmtoffset?: number } }[] } };
  const m = j.chart?.result?.[0]?.meta;
  if (!m?.regularMarketTime) throw new SourceError('không có giá');
  if (m.currency && m.currency !== w.quote) throw new SourceError(`giá yết bằng ${m.currency}, mã yết bằng ${w.quote}`);
  // The trading day at the exchange.
  const onDate = new Date((m.regularMarketTime + (m.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10);
  return [{ commodity: w.code, quote: w.quote, onDate, price: num(m.regularMarketPrice) }];
}

export async function fetchYahoo(fetch: Fetch, wanted: Wanted[]): Promise<Found[]> {
  const out: Found[] = [];
  for (const w of wanted) out.push(...parseYahoo(await get(fetch, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(w.symbol)}?range=5d&interval=1d`), w));
  return out;
}

/** Stooq CSV: Symbol,Date,Time,Open,High,Low,Close,Volume. */
export function parseStooq(body: string, w: Wanted): Found[] {
  const line = body.trim().split(/\r?\n/)[1];
  const cols = line?.split(',') ?? [];
  if (cols.length < 7 || !/^\d{4}-\d{2}-\d{2}$/.test(cols[1] ?? '')) throw new SourceError('không có giá');
  return [{ commodity: w.code, quote: w.quote, onDate: cols[1] as IsoDate, price: num(cols[6]) }];
}

export async function fetchStooq(fetch: Fetch, wanted: Wanted[]): Promise<Found[]> {
  const out: Found[] = [];
  for (const w of wanted) {
    const s = w.symbol.includes('.') ? w.symbol.toLowerCase() : `${w.symbol.toLowerCase()}.us`;
    out.push(...parseStooq(await get(fetch, `https://stooq.com/q/l/?s=${encodeURIComponent(s)}&f=sd2t2ohlcv&h&e=csv`), w));
  }
  return out;
}

export function parseAlphaVantage(body: string, w: Wanted): Found[] {
  const j = json(body) as { 'Global Quote'?: Record<string, string> };
  const q = j['Global Quote'];
  const day = q?.['07. latest trading day'];
  if (!q || !day) throw new SourceError('không có giá (hết lượt hoặc sai mã)');
  return [{ commodity: w.code, quote: w.quote, onDate: day, price: num(q['05. price']) }];
}

export async function fetchAlphaVantage(fetch: Fetch, wanted: Wanted[], key: string | undefined): Promise<Found[]> {
  if (!key) throw new SourceError('chưa đặt ALPHA_VANTAGE_KEY');
  const out: Found[] = [];
  for (const w of wanted) {
    out.push(...parseAlphaVantage(await get(fetch, `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(w.symbol)}&apikey=${encodeURIComponent(key)}`), w));
  }
  return out;
}

// ── Open-ended funds (NAV per unit, VND) ────────────────────────────────────────────────────

export function parseFmarket(body: string, w: Wanted, today: IsoDate): Found[] {
  const j = json(body) as { data?: { rows?: { shortName?: string; code?: string; nav?: number }[] } };
  const r = j.data?.rows?.find((x) => x.shortName === w.symbol || x.code === w.symbol);
  if (!r) throw new SourceError(`không thấy quỹ ${w.symbol}`);
  return [{ commodity: w.code, quote: 'VND', onDate: today, price: num(r.nav).toDecimalPlaces(2) }];
}

export async function fetchFmarket(fetch: Fetch, wanted: Wanted[], today: IsoDate): Promise<Found[]> {
  const out: Found[] = [];
  for (const w of wanted) {
    const body = JSON.stringify({
      types: ['NEW_FUND', 'TRADING_FUND'], issuerIds: [], sortOrder: 'DESC', sortField: 'navTo6Months', page: 1, pageSize: 20,
      isIpo: false, fundAssetTypes: [], bondRemainPeriods: [], searchField: w.symbol, isBuyByReward: false, thirdAppIds: [],
    });
    out.push(...parseFmarket(await get(fetch, 'https://api.fmarket.vn/res/products/filter', { method: 'POST', body, headers: { 'content-type': 'application/json' } }), w, today));
  }
  return out;
}

// ── Gold (buying price, VND) ────────────────────────────────────────────────────────────────

const perUnit = (perLuong: Decimal, unit: string | null) => (unit === 'chỉ' ? perLuong.div(10) : perLuong);

/** SJC: BuyValue in VND per lượng; symbol matches the start of TypeName ("Vàng SJC 1L"). */
export function parseSjc(body: string, wanted: Wanted[], today: IsoDate): Found[] {
  const j = json(body) as { success?: boolean; data?: { TypeName?: string; BranchName?: string; BuyValue?: number }[] };
  if (!j.success || !j.data) throw new SourceError('phản hồi lỗi');
  const out: Found[] = [];
  for (const w of wanted) {
    const sym = w.symbol === 'SJC' ? 'Vàng SJC 1L' : w.symbol;
    const r = j.data.find((x) => x.TypeName?.startsWith(sym) && (x.BranchName ?? 'Hồ Chí Minh') === 'Hồ Chí Minh') ?? j.data.find((x) => x.TypeName?.startsWith(sym));
    if (r) out.push({ commodity: w.code, quote: 'VND', onDate: today, price: perUnit(num(r.BuyValue), w.unit) });
  }
  if (out.length === 0) throw new SourceError('không thấy loại vàng');
  return out;
}

export const fetchSjc = async (fetch: Fetch, wanted: Wanted[], today: IsoDate) =>
  parseSjc(await get(fetch, 'https://sjc.com.vn/GoldPrice/Services/PriceService.ashx', { method: 'POST' }), wanted, today);

/** PNJ: giamua in thousand VND per chỉ; symbol is masp (SJC, N24K…). */
export function parsePnj(body: string, wanted: Wanted[], today: IsoDate): Found[] {
  const j = json(body) as { data?: { masp?: string; giamua?: number }[] };
  if (!Array.isArray(j.data)) throw new SourceError('phản hồi lỗi');
  const out: Found[] = [];
  for (const w of wanted) {
    const r = j.data.find((x) => x.masp === w.symbol);
    if (r) out.push({ commodity: w.code, quote: 'VND', onDate: today, price: perUnit(num(r.giamua).times(1000).times(10), w.unit) });
  }
  if (out.length === 0) throw new SourceError('không thấy loại vàng');
  return out;
}

export const fetchPnj = async (fetch: Fetch, wanted: Wanted[], today: IsoDate) =>
  parsePnj(await get(fetch, 'https://edge-api.pnj.io/ecom-frontend/v1/get-gold-price?zone=00'), wanted, today);

// ── Crypto (USD) ────────────────────────────────────────────────────────────────────────────

export function parseCoinGecko(body: string, wanted: Wanted[]): Found[] {
  const j = json(body) as Record<string, Record<string, number> | undefined>;
  const out: Found[] = [];
  for (const w of wanted) {
    const r = j[w.symbol];
    const q = w.quote.toLowerCase();
    if (r?.[q] && r.last_updated_at) out.push({ commodity: w.code, quote: w.quote, onDate: vnDate(r.last_updated_at), price: num(r[q]) });
  }
  if (out.length === 0) throw new SourceError('không có giá');
  return out;
}

export async function fetchCoinGecko(fetch: Fetch, wanted: Wanted[]): Promise<Found[]> {
  const ids = [...new Set(wanted.map((w) => w.symbol))].join(',');
  const vs = [...new Set(wanted.map((w) => w.quote.toLowerCase()))].join(',');
  return parseCoinGecko(await get(fetch, `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=${vs}&include_last_updated_at=true`), wanted);
}
