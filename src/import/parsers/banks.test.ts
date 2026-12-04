import { describe, expect, it } from 'vitest';
import { makeXlsx, techcombankXlsx, vibAccountXlsx, vibCardXlsx } from '@/tests/helpers/xlsx';
import { detectParser } from '..';
import { StatementError } from '../types';
import { cellText, excelSerialToIso, readXlsx } from '../xlsx';
import { techcombank } from './techcombank';
import { vibAccount, vibCard } from './vib';

describe('xlsx reader', () => {
  it('reads shared strings, numbers (E notation kept exact), sparse columns, stored or deflated', () => {
    for (const deflate of [true, false]) {
      const rows = readXlsx(makeXlsx([['a & <b>', null, { n: '6.3840885E7' }], [], [null, 'x\ny', { d: 46357 }]], { deflate }));
      expect(rows).toHaveLength(3);
      expect(rows[0]?.[0]).toEqual({ value: 'a & <b>', numeric: false, date: false });
      expect(rows[0]?.[1]).toBeUndefined();
      expect(rows[0]?.[2]).toEqual({ value: '6.3840885E7', numeric: true, date: false });
      expect(rows[1]).toEqual([]);
      expect(cellText(rows[2]?.[2])).toBe('2026-12-01');
    }
    expect(excelSerialToIso('46357')).toBe('2026-12-01');
    expect(() => readXlsx(new TextEncoder().encode('not a zip'))).toThrow(StatementError);
  });
});

const tcbLines = [
  { date: '05/11/2026', details: 'Thanh toan loi nhuan', credit: '1,677', balance: '1,001,677' },
  { date: '05/11/2026', party: 'CONG TY ABC', details: 'T.Toan QR - CUA HANG X', ref: 'FT26309000001\\BNK', debit: '76,000', balance: '925,677' },
  { date: '06/11/2026', party: 'NGUYEN VAN B', details: 'NGUYEN VAN B chuyen tien', ref: 'FT26310000002', credit: '2,500,000', balance: '3,425,677' },
  { date: '30/11/2026', details: 'CHUYEN TIEN SANG VIB', ref: 'FT26334000003', debit: '425,677', balance: '3,000,000' },
];

describe('Techcombank statement', () => {
  const file = techcombankXlsx(tcbLines, { from: '05/11/2026', to: '04/12/2026', opening: '1,000,000', closing: '3,000,000' });

  it('reads lines across page breaks, signs, references, counterparties, period and balances; skips the appendix', () => {
    const s = techcombank.parse(file, 'x.xlsx');
    expect(s.lines.map((l) => [l.occurredOn, l.amount, l.ref])).toEqual([
      ['2026-11-05', '1677', null],
      ['2026-11-05', '-76000', 'FT26309000001\\BNK'],
      ['2026-11-06', '2500000', 'FT26310000002'],
      ['2026-11-30', '-425677', 'FT26334000003'],
    ]);
    expect(s.lines[1]?.description).toBe('T.Toan QR - CUA HANG X · CONG TY ABC');
    expect(s.lines[2]?.description).toBe('NGUYEN VAN B chuyen tien'); // party already in the text
    expect(s.lines[1]?.balanceAfter).toBe('925677');
    expect(s).toMatchObject({
      periodFrom: '2026-11-05', periodTo: '2026-12-04', currency: 'VND',
      opening: { onDate: '2026-11-05', amount: '1000000' }, closing: { onDate: '2026-11-30', amount: '3000000' }, // last line, not "Đến ngày"
    });
  });

  it('refuses a statement whose lines do not add up to its balances', () => {
    const bad = techcombankXlsx(tcbLines, { from: '05/11/2026', to: '04/12/2026', opening: '1,000,000', closing: '3,000,001' });
    expect(() => techcombank.parse(bad, 'x')).toThrow(/cuối kỳ/);
    const broken = techcombankXlsx([{ ...tcbLines[0]!, balance: '9' }], { from: '05/11/2026', to: '04/12/2026', opening: '1,000,000', closing: '9' });
    expect(() => techcombank.parse(broken, 'x')).toThrow(/số dư sau dòng 1/);
  });
});

describe('VIB account statement', () => {
  const lines = [
    { date: '01/11/2026', details: 'Nap tien vao vi dien tu', debit: '59000', balance: '147440' },
    { date: '21/11/2026', details: 'NGUYEN VAN A FT26325000009', credit: '2000000', balance: '2147440' },
    { date: '27/11/2026', details: 'Thanh toan du no the', debit: '1500000', balance: '647440' },
    { date: '27/11/2026', details: 'Phi quan ly', debit: '33000', balance: '614440' },
  ];
  it('turns newest-first rows into chronological lines and reads the header balances', () => {
    const s = vibAccount.parse(vibAccountXlsx(lines, { from: '01/11/2026', to: '30/11/2026', opening: '206,440', closing: '614,440' }), 'x');
    expect(s.lines.map((l) => [l.occurredOn, l.amount, l.balanceAfter])).toEqual([
      ['2026-11-01', '-59000', '147440'],
      ['2026-11-21', '2000000', '2147440'],
      ['2026-11-27', '-1500000', '647440'],
      ['2026-11-27', '-33000', '614440'],
    ]);
    expect(s).toMatchObject({ currency: 'VND', periodFrom: '2026-11-01', periodTo: '2026-11-30', closing: { onDate: '2026-11-30', amount: '614440' } });
  });
  it('reads a USD account with cents', () => {
    const s = vibAccount.parse(
      vibAccountXlsx([{ date: '03/12/2026', details: 'PAYONEER INWARD', credit: '980.5', balance: '1080.5' }], { from: '01/12/2026', to: '31/12/2026', opening: '100.00', closing: '1,080.50', currency: 'USD' }),
      'x',
    );
    expect(s.lines[0]?.amount).toBe('980.5');
    expect(s.currency).toBe('USD');
  });
});

describe('VIB credit card statement', () => {
  it('books purchases as more debt and payments as less, on the post date; balances are negative', () => {
    const s = vibCard.parse(
      vibCardXlsx(
        [
          { date: '29/10/2026', details: 'Thanh toan du no the', credit: '3000000.0' },
          { date: '30/10/2026', post: '31/10/2026', details: 'Phi bao hiem the', debit: '96520.0' },
          { date: '27/11/2026', details: 'LAI/INTEREST', debit: '1.25E5' },
        ],
        { statementDate: '27/11/2026', previous: '6.0E6', end: '3221520.0' },
      ),
      'x',
    );
    expect(s.lines.map((l) => [l.occurredOn, l.amount])).toEqual([
      ['2026-10-29', '3000000'],
      ['2026-10-31', '-96520'],
      ['2026-11-27', '-125000'],
    ]);
    expect(s).toMatchObject({ currency: 'VND', opening: { amount: '-6000000' }, closing: { onDate: '2026-11-27', amount: '-3221520' } });
  });
});

describe('CSV exports of the same sheets', () => {
  it('read exactly like the workbook (text cells, "3,000,000.00" amounts)', () => {
    const t = { from: '05/11/2026', to: '04/12/2026', opening: '1,000,000', closing: '3,000,000' };
    expect(techcombank.parse(techcombankXlsx(tcbLines, t, 'csv'), 'x.csv')).toEqual(techcombank.parse(techcombankXlsx(tcbLines, t), 'x.xlsx'));

    const vl = [
      { date: '02/11/2026', details: 'Nap tien, vi "A"', debit: '59000', balance: '147440' },
      { date: '21/11/2026', details: 'Nhan tien', credit: '2000000', balance: '2147440' },
    ];
    const vo = { from: '01/11/2026', to: '30/11/2026', opening: '206,440', closing: '2,147,440' };
    const csv = vibAccount.parse(vibAccountXlsx(vl, vo, 'csv'), 'x.csv');
    expect(csv.lines.map((l) => [l.occurredOn, l.amount, l.description, l.balanceAfter])).toEqual([
      ['2026-11-02', '-59000', 'Nap tien, vi "A"', '147440'],
      ['2026-11-21', '2000000', 'Nhan tien', '2147440'],
    ]);
    expect(csv.closing).toEqual(vibAccount.parse(vibAccountXlsx(vl, vo), 'x.xlsx').closing);

    const cl = [
      { date: '29/10/2026', details: 'Thanh toan du no the', credit: '3000000' },
      { date: '27/11/2026', details: 'LAI/INTEREST', debit: '125000.5' },
    ];
    const co = { statementDate: '27/11/2026', previous: '6000000', end: '3125000.5' };
    const card = vibCard.parse(vibCardXlsx(cl, co, 'csv'), 'x.csv');
    expect(card.lines.map((l) => l.amount)).toEqual(['3000000', '-125000.5']);
    expect(card).toMatchObject({ opening: { amount: '-6000000' }, closing: { amount: '-3125000.5' }, currency: 'VND' });
  });
});

describe('format detection', () => {
  it('recognises each bank layout, and falls back to the standard CSV for .csv', () => {
    const tcb = techcombankXlsx(tcbLines, { from: '05/11/2026', to: '04/12/2026', opening: '1,000,000', closing: '3,000,000' });
    const vib = vibAccountXlsx([], { from: '01/11/2026', to: '30/11/2026', opening: '0', closing: '0' });
    const card = vibCardXlsx([], { statementDate: '27/11/2026', previous: '0', end: '0' });
    expect(detectParser(tcb, 'a.xlsx')?.id).toBe('techcombank');
    expect(detectParser(vib, 'a.xlsx')?.id).toBe('vib');
    expect(detectParser(card, 'a.xlsx')?.id).toBe('vib-card');
    expect(detectParser(new TextEncoder().encode('ngay,so_tien,mo_ta\n'), 'a.csv')?.id).toBe('csv');
    expect(detectParser(makeXlsx([['khác']]), 'a.xlsx')).toBeUndefined();
    const tcbCsv = techcombankXlsx(tcbLines, { from: '05/11/2026', to: '04/12/2026', opening: '1,000,000', closing: '3,000,000' }, 'csv');
    expect(detectParser(tcbCsv, 'a.csv')?.id).toBe('techcombank');
    expect(detectParser(vibAccountXlsx([], { from: '01/11/2026', to: '30/11/2026', opening: '0', closing: '0' }, 'csv'), 'a.csv')?.id).toBe('vib');
    expect(detectParser(vibCardXlsx([], { statementDate: '27/11/2026', previous: '0', end: '0' }, 'csv'), 'a.csv')?.id).toBe('vib-card');
  });
});
