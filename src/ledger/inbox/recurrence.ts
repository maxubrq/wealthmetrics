/** Due dates of a recurring rule (weekly / monthly / yearly, every `interval`), pure. */
import type { IsoDate } from '../types';

export type Freq = 'weekly' | 'monthly' | 'yearly';

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based

/** The k-th due date counted from `start` (k = 0 is `start`). Month ends clamp: 31 Jan → 28/29 Feb. */
export function nthDue(start: IsoDate, freq: Freq, interval: number, k: number): IsoDate {
  const [y, m, d] = start.split('-').map((x) => parseInt(x, 10)) as [number, number, number];
  if (freq === 'weekly') {
    const t = new Date(Date.UTC(y, m - 1, d + 7 * interval * k));
    return t.toISOString().slice(0, 10);
  }
  const months = (freq === 'monthly' ? interval : 12 * interval) * k;
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad(nm)}-${pad(Math.min(d, daysIn(ny, nm)))}`;
}

/** Due dates from `from` (inclusive) up to `until` (inclusive), never past `end`. */
export function dueDates(
  rule: { startOn: IsoDate; freq: Freq; interval: number; endOn: IsoDate | null },
  from: IsoDate,
  until: IsoDate,
): IsoDate[] {
  const out: IsoDate[] = [];
  for (let k = 0; k < 10_000; k++) {
    const due = nthDue(rule.startOn, rule.freq, rule.interval, k);
    if (due > until || (rule.endOn && due > rule.endOn)) break;
    if (due >= from) out.push(due);
  }
  return out;
}

/** First due date strictly after `after`. */
export function nextDueAfter(rule: { startOn: IsoDate; freq: Freq; interval: number }, after: IsoDate): IsoDate {
  for (let k = 0; ; k++) {
    const due = nthDue(rule.startOn, rule.freq, rule.interval, k);
    if (due > after) return due;
  }
}
