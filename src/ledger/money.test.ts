import { describe, expect, it } from 'vitest';
import { Decimal, dec, parseUserAmount, sumBy, toDb } from './money';

describe('dec', () => {
  it('parses canonical decimal strings exactly', () => {
    expect(dec('0.1').plus(dec('0.2')).toFixed()).toBe('0.3');
    expect(dec('-12345678901234567890.12345678').toFixed()).toBe('-12345678901234567890.12345678');
  });
  it('rejects non-decimal input', () => {
    expect(() => dec('1e5')).toThrow();
    expect(() => dec('abc')).toThrow();
    expect(() => dec('')).toThrow();
  });
});

describe('toDb', () => {
  it('accepts up to 8 decimals and 20 integer digits', () => {
    expect(toDb(new Decimal('99999999999999999999.99999999'))).toBe('99999999999999999999.99999999');
  });
  it('rejects more than 8 decimals', () => {
    expect(() => toDb(new Decimal('0.000000001'))).toThrow(/decimal places/);
  });
  it('rejects more than 20 integer digits', () => {
    expect(() => toDb(new Decimal('100000000000000000000'))).toThrow(/too large/);
  });
});

describe('parseUserAmount', () => {
  it.each([
    ['5.000.000', '5000000'],
    ['5000000', '5000000'],
    ['9.214,60', '9214.6'],
    ['1234,5', '1234.5'],
    ['−1.250.000', '-1250000'],
    ['-18.500.000', '-18500000'],
    ['+15.000.000', '15000000'],
    [' 1 200 000 ', '1200000'],
    ['0,00000001', '1e-8'],
  ])('%s → %s', (input, expected) => {
    expect(parseUserAmount(input).equals(new Decimal(expected))).toBe(true);
  });
  it.each(['1.5', '1,2,3', '', 'abc', '1.23.456', '12.3456'])('rejects %s', (input) => {
    expect(() => parseUserAmount(input)).toThrow();
  });
});

describe('sumBy', () => {
  it('sums per key without float error', () => {
    const r = sumBy(
      [
        { c: 'USD', a: '0.1' },
        { c: 'USD', a: '0.2' },
        { c: 'VND', a: '-5' },
      ],
      (x) => x.c,
      (x) => dec(x.a),
    );
    expect(r.get('USD')?.toFixed()).toBe('0.3');
    expect(r.get('VND')?.toFixed()).toBe('-5');
  });
});
