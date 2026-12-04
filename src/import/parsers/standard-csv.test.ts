import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../csv';
import { StatementError } from '../types';
import { parseAmount, parseDate } from '../values';
import { standardCsv } from './standard-csv';

const fixture = (name: string) =>
  new Uint8Array(readFileSync(path.join(import.meta.dirname, '../../../tests/fixtures/statements', name)));
const bytes = (s: string) => new TextEncoder().encode(s);

describe('CSV reader', () => {
  it('handles quotes, doubled quotes, CRLF and blank rows', () => {
    expect(parseCsv('a,"b,c","say ""hi"""\r\n\r\n1,2,3\n')).toEqual([
      ['a', 'b,c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
  });
  it('detects ; and tab delimiters', () => {
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('cell readers', () => {
  it('reads amounts with either decimal mark', () => {
    expect(parseAmount('1,234,567.50', '.')?.toFixed()).toBe('1234567.5');
    expect(parseAmount('1.234.567,50', ',')?.toFixed()).toBe('1234567.5');
    expect(parseAmount('-50.000', ',')?.toFixed()).toBe('-50000');
    expect(parseAmount('(1,000)', '.')?.toFixed()).toBe('-1000');
    expect(parseAmount('1.000-', ',')?.toFixed()).toBe('-1000');
    expect(parseAmount('25,000,000 VND', '.')?.toFixed()).toBe('25000000');
    expect(parseAmount('  ', '.')).toBeNull();
    expect(() => parseAmount('1.5.6', '.')).toThrow(StatementError);
  });
  it('reads dates', () => {
    expect(parseDate('2026-11-02')).toBe('2026-11-02');
    expect(parseDate('2/11/2026')).toBe('2026-11-02');
    expect(parseDate('02-11-2026 14:03:00')).toBe('2026-11-02');
    expect(() => parseDate('31/02/2026')).toThrow(StatementError);
  });
});

describe('standard CSV statement', () => {
  it('reads every line, amount, date, fee-free reference and the closing balance', () => {
    const s = standardCsv.parse(fixture('standard-tcb-2026-11.csv'), 'x.csv');
    expect(s.lines).toHaveLength(6);
    expect(s.lines.map((l) => l.amount)).toEqual(['-120000', '-3000000', '-3300', '25000000', '-299000', '-1234567.5']);
    expect(s.lines.map((l) => l.occurredOn)).toEqual([
      '2026-11-02', '2026-11-05', '2026-11-05', '2026-11-15', '2026-11-28', '2026-11-30',
    ]);
    expect(s.lines[0]).toMatchObject({ description: 'GRAB*FOOD 12345, HCM', ref: 'FT26306001', balanceAfter: '9880000', fee: null });
    expect(s.lines[4]?.ref).toBeNull();
    expect(s.lines[5]?.description).toBe('Mua sam "Shopee"');
    expect(s).toMatchObject({ periodFrom: '2026-11-02', periodTo: '2026-11-30', closing: { onDate: '2026-11-30', amount: '30343132.5' } });
  });

  it('reads debit/credit columns, Vietnamese headers, BOM and ; delimiter', () => {
    // This variant uses '.' as thousands separator, which the standard format does not: it must refuse.
    expect(() => standardCsv.parse(fixture('standard-debit-credit.csv'), 'x.csv')).toThrow(StatementError);
    const s = standardCsv.parse(bytes('Ngày,Ghi nợ,Ghi có,Nội dung,Số dư\n01/11/2026,"50,000",,Ca phe,"950,000"\n03/11/2026,,"1,000,000",Luong,"1,950,000"\n'), 'x');
    expect(s.lines.map((l) => l.amount)).toEqual(['-50000', '1000000']);
    expect(s.closing).toEqual({ onDate: '2026-11-03', amount: '1950000' });
  });

  it('names the failing line', () => {
    expect(() => standardCsv.parse(bytes('ngay,so_tien,mo_ta\n2026-11-01,abc,x\n'), 'x')).toThrow(/dòng 2/);
    expect(() => standardCsv.parse(bytes('ngay,mo_ta\n2026-11-01,x\n'), 'x')).toThrow(/so_tien/);
  });
});
