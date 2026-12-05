/**
 * Pure forecast model (SPEC "Dự báo 31/12"). No database, no clock.
 * Income per segment = avg3 × (1+growth)^index × fraction; variable spend = avg6 × fraction.
 */
import { addDays, addMonths, days, monthEnd } from '../accrual';
import { Decimal } from '../money';
import type { IsoDate } from '../types';

export interface MonthFlow {
  month: IsoDate; // yyyy-mm-01
  income: Decimal;
  expense: Decimal; // negative
  net: Decimal;
}

export interface Segment {
  month: IsoDate;
  from: IsoDate; // first day covered
  to: IsoDate; // last day covered, inclusive
  fraction: Decimal; // covered days / days in the month
  index: number; // calendar months from the month before today's month to this month, >= 1
}

export const GROWTH_CAP = new Decimal('0.3');

const monthStart = (d: IsoDate): IsoDate => `${d.slice(0, 7)}-01`;
const monthIndex = (d: IsoDate) => parseInt(d.slice(0, 4), 10) * 12 + parseInt(d.slice(5, 7), 10);

/** (today, to] cut by calendar month. */
export function segments(today: IsoDate, to: IsoDate): Segment[] {
  const out: Segment[] = [];
  const base = monthIndex(today) - 1;
  let from = addDays(today, 1);
  while (from <= to) {
    const month = monthStart(from);
    const end = monthEnd(from);
    const last = end < to ? end : to;
    out.push({
      month,
      from,
      to: last,
      fraction: new Decimal(days(from, last) + 1).div(days(month, addMonths(month, 1))),
      index: monthIndex(month) - base,
    });
    from = addDays(last, 1);
  }
  return out;
}

const mean = (xs: Decimal[]) => (xs.length === 0 ? new Decimal(0) : Decimal.sum(...xs).div(xs.length));

function median(xs: Decimal[]): Decimal {
  const s = [...xs].sort((a, b) => a.cmp(b));
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2]! : s[n / 2 - 1]!.add(s[n / 2]!).div(2);
}

export interface IncomeBasis {
  months: number;
  avg3: Decimal;
  growth: Decimal;
  rates: Decimal[];
  clamped: boolean;
}

/** history: complete months, oldest first, exclusions already applied. */
export function incomeBasis(history: MonthFlow[]): IncomeBasis {
  const avg3 = mean(history.slice(-3).map((m) => m.income));
  const last6 = history.slice(-6).map((m) => m.income);
  const rates: Decimal[] = [];
  for (let i = 1; i < last6.length; i++) {
    if (!last6[i - 1]!.isZero()) rates.push(last6[i]!.div(last6[i - 1]!).sub(1));
  }
  if (history.length < 2 || rates.length === 0) {
    return { months: history.length, avg3, growth: new Decimal(0), rates, clamped: false };
  }
  const raw = median(rates);
  const growth = Decimal.max(GROWTH_CAP.neg(), Decimal.min(GROWTH_CAP, raw));
  return { months: history.length, avg3, growth, rates, clamped: !growth.eq(raw) };
}

export function variableBasis(history: MonthFlow[]): { months: number; avg6: Decimal } {
  const last = history.slice(-6);
  return { months: last.length, avg6: mean(last.map((m) => m.expense)) };
}

/** Half-width of the range: sample stdev (n-1) of monthly net x sqrt(monthsAhead); null under 3 months. */
export function band(netHistory: Decimal[], monthsAhead: Decimal): Decimal | null {
  const n = netHistory.length;
  if (n < 3) return null;
  const mu = mean(netHistory);
  const ss = Decimal.sum(...netHistory.map((x) => x.sub(mu).pow(2)));
  return ss.div(n - 1).sqrt().mul(monthsAhead.sqrt());
}
