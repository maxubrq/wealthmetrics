import { describe, expect, it } from 'vitest';
import { Decimal } from '@/src/ledger/money';
import { GROWTH_CAP, band, incomeBasis, segments, variableBasis, type MonthFlow } from '@/src/ledger/forecast/model';

const D = (v: string | number) => new Decimal(v);
const M = 1_000_000;
const flow = (income: number, expense = 0, i = 0): MonthFlow => ({
  month: `2026-${String(i + 1).padStart(2, '0')}-01`,
  income: D(income),
  expense: D(-expense),
  net: D(income - expense),
});
const flows = (incomes: number[]) => incomes.map((v, i) => flow(v, 0, i));

describe('segments', () => {
  it('splits the rest of the current month', () => {
    const s = segments('2026-12-05', '2026-12-31');
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ month: '2026-12-01', from: '2026-12-06', to: '2026-12-31', index: 1 });
    expect(s[0]!.fraction.eq(D(26).div(31))).toBe(true);
  });
  it('cuts across calendar months', () => {
    const s = segments('2026-12-05', '2027-02-14');
    expect(s.map((x) => x.index)).toEqual([1, 2, 3]);
    expect(s[0]!.fraction.eq(D(26).div(31))).toBe(true);
    expect(s[1]).toMatchObject({ month: '2027-01-01', from: '2027-01-01', to: '2027-01-31' });
    expect(s[1]!.fraction.eq(1)).toBe(true);
    expect(s[2]).toMatchObject({ from: '2027-02-01', to: '2027-02-14' });
    expect(s[2]!.fraction.eq(D(14).div(28))).toBe(true);
  });
  it('is empty when to <= today', () => {
    expect(segments('2026-12-05', '2026-12-05')).toEqual([]);
    expect(segments('2026-12-05', '2026-12-01')).toEqual([]);
  });
});

describe('incomeBasis', () => {
  it('handles no history', () => {
    const b = incomeBasis([]);
    expect(b.months).toBe(0);
    expect(b.avg3.eq(0)).toBe(true);
    expect(b.growth.eq(0)).toBe(true);
    expect(b.clamped).toBe(false);
  });
  it('one month has zero growth', () => {
    const b = incomeBasis(flows([30 * M]));
    expect(b.avg3.eq(30 * M)).toBe(true);
    expect(b.growth.eq(0)).toBe(true);
  });
  it('skips zero denominators and clamps the median', () => {
    const b = incomeBasis(flows([10 * M, 0, 12 * M, 15 * M]));
    expect(b.avg3.eq(9 * M)).toBe(true);
    expect(b.rates.map((r) => r.toString())).toEqual(['-1', '0.25']);
    expect(b.growth.eq(GROWTH_CAP.neg())).toBe(true);
    expect(b.clamped).toBe(true);
  });
  it('skips months whose previous income is zero or negative', () => {
    const b = incomeBasis(flows([-5 * M, 10 * M, 12 * M]));
    expect(b.rates.map((r) => r.toString())).toEqual(['0.2']);
  });
  it('steady 2% growth is not clamped', () => {
    const v = [100 * M];
    for (let i = 1; i < 6; i++) v.push(v[i - 1]! * 1.02);
    const b = incomeBasis(flows(v));
    expect(b.growth.toDecimalPlaces(6).eq('0.02')).toBe(true);
    expect(b.clamped).toBe(false);
  });
});

describe('variableBasis', () => {
  it('zero months', () => {
    expect(variableBasis([])).toMatchObject({ months: 0 });
    expect(variableBasis([]).avg6.eq(0)).toBe(true);
  });
  it('uses only the last 6 of 8 months', () => {
    const h = [100, 100, 1, 2, 3, 4, 5, 6].map((e, i) => flow(0, e * M, i));
    const b = variableBasis(h);
    expect(b.months).toBe(6);
    expect(b.avg6.eq(D(-21 * M).div(6))).toBe(true);
  });
});

describe('band', () => {
  it('null under 3 months', () => {
    expect(band([D(1), D(2)], D(1))).toBeNull();
  });
  it('zero for constant net', () => {
    expect(band([D(10 * M), D(10 * M), D(10 * M)], D(4))!.eq(0)).toBe(true);
  });
  it('sample stdev times sqrt(monthsAhead)', () => {
    expect(band([D(5 * M), D(10 * M), D(15 * M)], D(4))!.eq(10 * M)).toBe(true);
  });
  it('narrower for steadier data', () => {
    const wide = band([D(5 * M), D(10 * M), D(15 * M)], D(4))!;
    const narrow = band([D(9 * M), D(10 * M), D(11 * M)], D(4))!;
    expect(narrow.lt(wide)).toBe(true);
  });
});
