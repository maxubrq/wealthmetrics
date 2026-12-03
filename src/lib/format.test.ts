import { describe, expect, it } from 'vitest';
import { Decimal } from '@/src/ledger/money';
import { formatCompact, formatDate, formatExact, formatPercent, formatShortDate } from './format';

// DESIGN_STYLE.md §3.1 reference table.
const TABLE: [string, string, string][] = [
  ['0', '0', '0'],
  ['999', '999', '999'],
  ['1000', '1.000', '1 nghìn'],
  ['185000', '185.000', '185 nghìn'],
  ['1200000', '1.200.000', '1,2 tr'],
  ['38500000', '38.500.000', '38,5 tr'],
  ['999999999', '999.999.999', '1,00 tỷ'],
  ['1000000000', '1.000.000.000', '1,00 tỷ'],
  ['2470183500', '2.470.183.500', '2,47 tỷ'],
  ['-630000000', '−630.000.000', '−630 tr'],
];

describe('formatExact / formatCompact (§3.1)', () => {
  it.each(TABLE)('%s → %s | %s', (v, exact, compact) => {
    expect(formatExact(v)).toBe(exact);
    expect(formatCompact(v)).toBe(compact);
  });

  it('uses U+2212 for minus, never a hyphen', () => {
    expect(formatExact('-1250000')).toBe('−1.250.000');
    expect(formatExact('-1250000')).not.toContain('-');
  });

  it('signs positive values on request (Δ context)', () => {
    expect(formatExact('14500000', { sign: 'always' })).toBe('+14.500.000');
    expect(formatExact('0', { sign: 'always' })).toBe('0');
    expect(formatCompact('14500000', { sign: 'always' })).toBe('+14,5 tr');
  });

  it('writes decimals with a comma, exactly, without float error', () => {
    expect(formatExact('9214.6', { decimals: 2 })).toBe('9.214,60');
    expect(formatExact('0.1', { decimals: 2 })).toBe('0,10');
    expect(formatExact(new Decimal('12345678901234567890.12345678'), { decimals: 8 })).toBe(
      '12.345.678.901.234.567.890,12345678',
    );
  });

  it('rounds half up and never prints −0', () => {
    expect(formatExact('2.5')).toBe('3');
    expect(formatExact('-0.4')).toBe('0');
    expect(formatExact('1234.565', { decimals: 2 })).toBe('1.234,57');
  });

  it('compact picks the unit after rounding', () => {
    expect(formatCompact('999999')).toBe('1 tr');
    expect(formatCompact('999499')).toBe('999 nghìn');
    expect(formatCompact('1950000')).toBe('2 tr');
  });
});

describe('other formats', () => {
  it('percent with one decimal and a space', () => {
    expect(formatPercent(new Decimal('0.0711'))).toBe('7,1 %');
    expect(formatPercent(new Decimal('-0.018'), { sign: 'always' })).toBe('−1,8 %');
  });
  it('dates', () => {
    expect(formatDate('2026-12-03')).toBe('03/12/2026');
    expect(formatShortDate('2026-12-03')).toBe('03/12');
  });
});
