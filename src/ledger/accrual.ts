/**
 * Interest arithmetic shared by term deposits and bonds (SPEC "Lãi dồn tích"). Pure functions.
 *
 * Interest over [start, end) = principal × rate × yearFraction(start, end). "Accrued through the
 * end of day d" uses end = d + 1. Entries book differences of the rounded cumulative figure, so the
 * entries of one period always add up to that period's interest.
 */
import { Decimal } from './money';
import type { IsoDate } from './types';

export type DayCount = 'act365' | 'act360' | 'actact' | '30_360';

const ms = (d: IsoDate) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export const addDays = (d: IsoDate, n: number): IsoDate => iso(ms(d) + n * 86_400_000);
export const days = (from: IsoDate, to: IsoDate): number => Math.round((ms(to) - ms(from)) / 86_400_000);

const parts = (d: IsoDate) => d.split('-').map((x) => parseInt(x, 10)) as [number, number, number];
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, '0');

/** Same day n months later, clamped to the month's end (31/01 + 1 month = 28/02 or 29/02). */
export function addMonths(d: IsoDate, n: number): IsoDate {
  const [y, m, day] = parts(d);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad(nm)}-${pad(Math.min(day, lastDay(ny, nm)))}`;
}

export const monthEnd = (d: IsoDate): IsoDate => {
  const [y, m] = parts(d);
  return `${y}-${pad(m)}-${pad(lastDay(y, m))}`;
};

/** Month-end dates in [from, to], both inclusive. */
export function monthEnds(from: IsoDate, to: IsoDate): IsoDate[] {
  const out: IsoDate[] = [];
  for (let e = monthEnd(from); e <= to; e = monthEnd(addDays(e, 1))) out.push(e);
  return out;
}

/** Whole months from `a` to `b` when b is a + n months exactly, else null. */
export function wholeMonths(a: IsoDate, b: IsoDate): number | null {
  const [ya, ma] = parts(a);
  const [yb, mb] = parts(b);
  const n = (yb - ya) * 12 + (mb - ma);
  return n > 0 && addMonths(a, n) === b ? n : null;
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Year fraction of [start, end) under a day-count convention. */
export function yearFraction(dc: DayCount, start: IsoDate, end: IsoDate): Decimal {
  if (end <= start) return new Decimal(0);
  switch (dc) {
    case 'act365':
      return new Decimal(days(start, end)).div(365);
    case 'act360':
      return new Decimal(days(start, end)).div(360);
    case 'actact': {
      // Days in each calendar year over that year's length.
      let total = new Decimal(0);
      let cur = start;
      while (cur < end) {
        const [y] = parts(cur);
        const next = `${y + 1}-01-01` < end ? `${y + 1}-01-01` : end;
        total = total.plus(new Decimal(days(cur, next)).div(isLeap(y) ? 366 : 365));
        cur = next;
      }
      return total;
    }
    case '30_360': {
      // US (NASD) 30/360.
      const [y1, m1, d1raw] = parts(start);
      const [y2, m2, d2raw] = parts(end);
      const d1 = d1raw === 31 ? 30 : d1raw;
      const d2 = d2raw === 31 && d1 >= 30 ? 30 : d2raw;
      return new Decimal(360 * (y2 - y1) + 30 * (m2 - m1) + (d2 - d1)).div(360);
    }
  }
}

/** Interest on `principal` at an annual `rate` over [start, end), rounded to `decimals`. */
export function interest(principal: Decimal, rate: Decimal, dc: DayCount, start: IsoDate, end: IsoDate, decimals: number): Decimal {
  return principal.times(rate).times(yearFraction(dc, start, end)).toDecimalPlaces(decimals);
}

export interface Period {
  start: IsoDate;
  /** Payment date; interest covers [start, end). */
  end: IsoDate;
  final: boolean;
}

/** Interest periods from `from` to `to`, stepping `months` (null: one period). */
export function periods(from: IsoDate, to: IsoDate, months: number | null): Period[] {
  if (!months) return [{ start: from, end: to, final: true }];
  const out: Period[] = [];
  for (let i = 0; ; i++) {
    const start = addMonths(from, i * months);
    if (start >= to) break;
    const next = addMonths(from, (i + 1) * months);
    const end = next >= to ? to : next;
    out.push({ start, end, final: end === to });
  }
  return out;
}

/**
 * Month-end accrual points inside a period: month ends L with start ≤ L and L + 1 < end (the
 * period's last day is settled by the payment itself). Each with the cumulative end date L + 1.
 */
export function accrualPoints(p: Period, upTo: IsoDate): IsoDate[] {
  return monthEnds(p.start, upTo).filter((l) => l >= p.start && addDays(l, 1) < p.end);
}
