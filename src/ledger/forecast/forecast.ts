/**
 * Forecast of net worth to any date (SPEC "Dự báo 31/12"). Each month is the sum of four rounded
 * components: income trend, known scheduled items, variable spending, assumed price growth.
 */
import type { Tx } from '@/src/db/client';
import { addMonths } from '../accrual';
import { LedgerError } from '../errors';
import { Decimal } from '../money';
import { netWorth } from '../net-worth';
import type { IsoDate } from '../types';
import { PriceBook } from '../valuation';
import { listAssumptions } from './assumptions';
import { monthlyHistory } from './history';
import { knownItems, type KnownItem } from './known';
import { band, incomeBasis, segments, variableBasis, type IncomeBasis } from './model';

export interface ForecastMonth {
  month: IsoDate;
  fraction: Decimal;
  income: Decimal;
  known: Decimal;
  variable: Decimal;
  /** Price growth by assumption. */
  growth: Decimal;
  total: Decimal;
}

export interface Forecast {
  today: IsoDate;
  to: IsoDate;
  display: string;
  start: Decimal;
  months: ForecastMonth[];
  center: Decimal;
  band: { low: Decimal; high: Decimal } | null;
  basis: { months: number; income: IncomeBasis; variable: { months: number; avg6: Decimal } };
  items: KnownItem[];
  missingRates: string[];
}

/** 31/12 of this year; on 31/12 itself, 31/12 of next year (a 0-day forecast says nothing). */
export const endOfYear = (today: IsoDate): IsoDate => {
  const year = today.slice(0, 4);
  return `${today.endsWith('-12-31') ? addMonths(`${year}-01-01` as IsoDate, 12).slice(0, 4) : year}-12-31` as IsoDate;
};

export async function forecast(sql: Tx, opts: { today: IsoDate; to: IsoDate; display: string }): Promise<Forecast> {
  const { today, to, display } = opts;
  if (to > addMonths(today, 120)) throw new LedgerError('invalid_input', 'dự báo tối đa 10 năm');

  const prices = await PriceBook.load(sql, today);
  const decimals = prices.commodities.get(display)?.decimals;
  if (decimals === undefined) throw new LedgerError('not_found', `chưa có đồng ${display}`);
  const round = (x: Decimal) => x.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);

  const nw = await netWorth(sql, { asOf: today, display, prices });
  const start = round(nw.netWorth);
  const history = await monthlyHistory(sql, { today, display, prices });
  const basis = {
    months: history.complete.length,
    income: incomeBasis(history.complete),
    variable: variableBasis(history.complete),
  };
  const knownRaw = to > today ? await knownItems(sql, { today, to, display, prices }) : { items: [], missingRates: [] };
  // Round each item to the display decimals first, so the listed items add up exactly to the month column.
  const known = { ...knownRaw, items: knownRaw.items.map((i) => ({ ...i, netWorth: round(i.netWorth) })) };
  const missingRates = [...new Set([...history.missingRates, ...known.missingRates])].sort();

  if (to <= today) {
    return { today, to, display, start, months: [], center: start, band: null, basis, items: known.items, missingRates };
  }

  // Value today of the holdings of each kind with a growth assumption (asset accounts only).
  const value = new Map<string, Decimal>();
  for (const b of nw.byCommodity) {
    const kind = prices.commodities.get(b.commodity)?.kind;
    const u = prices.unit(b.commodity, display, today);
    if (!kind || kind === 'fiat' || !u) continue;
    value.set(kind, (value.get(kind) ?? new Decimal(0)).plus(b.assets.times(u.value)));
  }
  const rates = (await listAssumptions(sql)).filter((a) => value.has(a.kind));

  const segs = segments(today, to);
  const months: ForecastMonth[] = [];
  let before = new Decimal(0);
  for (const s of segs) {
    const after = before.plus(s.fraction);
    const income = basis.income.avg3.times(basis.income.growth.plus(1).pow(s.index)).times(s.fraction);
    const knownSum = known.items.filter((i) => i.on >= s.from && i.on <= s.to).reduce((a, i) => a.plus(i.netWorth), new Decimal(0));
    const variable = basis.variable.avg6.times(s.fraction);
    let growth = new Decimal(0);
    for (const a of rates) {
      const r = a.annualRate.plus(1);
      growth = growth.plus(value.get(a.kind)!.times(r.pow(after.div(12)).minus(r.pow(before.div(12)))));
    }
    const m = {
      month: s.month,
      fraction: s.fraction,
      income: round(income),
      known: round(knownSum),
      variable: round(variable),
      growth: round(growth),
    };
    months.push({ ...m, total: m.income.plus(m.known).plus(m.variable).plus(m.growth) });
    before = after;
  }

  const center = months.reduce((a, m) => a.plus(m.total), start);
  const nets = history.raw.slice(-6).map((m) => m.net);
  const half = band(nets, before);
  const rounded = half && history.complete.length >= 3 ? round(half) : null;
  return {
    today, to, display, start, months, center,
    band: rounded ? { low: center.minus(rounded), high: center.plus(rounded) } : null,
    basis, items: known.items, missingRates,
  };
}
