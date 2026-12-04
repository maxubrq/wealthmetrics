/**
 * "CSV chuẩn": the app's own statement format, for tests and for any statement converted by hand
 * until its bank has a parser. Chronological rows, '.' as decimal mark, ',' may group thousands.
 *
 *   ngay,so_tien,mo_ta,ma_gd,so_du,phi
 *   2026-12-01,-150000,Grab,FT123,850000,
 *
 * Required: ngay, mo_ta, and so_tien (signed) or ghi_no + ghi_co (debit, credit as positives).
 * Optional: ma_gd (bank reference), so_du (balance after the line), phi (fee inside the amount).
 * The closing balance is the so_du of the last row.
 */
import { Decimal } from '@/src/ledger/money';
import { decodeText, parseCsv } from '../csv';
import { StatementError, type ParsedStatement, type StatementLine, type StatementParser } from '../types';
import { amountString, headerKey, parseAmount, parseDate } from '../values';

const ALIASES: Record<string, string[]> = {
  date: ['ngay', 'date', 'ngay_giao_dich'],
  amount: ['so_tien', 'amount'],
  debit: ['ghi_no', 'debit', 'rut_ra'],
  credit: ['ghi_co', 'credit', 'gui_vao'],
  description: ['mo_ta', 'description', 'noi_dung', 'dien_giai'],
  ref: ['ma_gd', 'ref', 'so_tham_chieu', 'ma_tham_chieu'],
  balance: ['so_du', 'balance'],
  fee: ['phi', 'fee'],
};

export function columnIndex(header: string[]): Partial<Record<keyof typeof ALIASES, number>> {
  const keys = header.map(headerKey);
  const out: Partial<Record<string, number>> = {};
  for (const [name, aliases] of Object.entries(ALIASES)) {
    const i = keys.findIndex((k) => aliases.includes(k));
    if (i >= 0) out[name] = i;
  }
  return out;
}

export const standardCsv: StatementParser = {
  id: 'csv',
  label: 'CSV chuẩn (ngay, so_tien, mo_ta, ma_gd, so_du, phi)',
  extensions: ['csv', 'txt'],
  parse(bytes) {
    const [header, ...rows] = parseCsv(decodeText(bytes));
    if (!header) throw new StatementError('file trống');
    const col = columnIndex(header);
    if (col.date === undefined || col.description === undefined) {
      throw new StatementError('CSV chuẩn cần các cột ngay, mo_ta và so_tien (hoặc ghi_no, ghi_co)');
    }
    if (col.amount === undefined && (col.debit === undefined || col.credit === undefined)) {
      throw new StatementError('thiếu cột so_tien (hoặc ghi_no và ghi_co)');
    }
    const cell = (r: string[], i: number | undefined) => (i === undefined ? '' : (r[i] ?? '').trim());

    const lines: StatementLine[] = rows.map((r, n) => {
      const where = `dòng ${n + 2}`;
      try {
        let amount = col.amount === undefined ? null : parseAmount(cell(r, col.amount), '.');
        if (amount === null) {
          const debit = parseAmount(cell(r, col.debit), '.');
          const credit = parseAmount(cell(r, col.credit), '.');
          amount = (credit?.abs() ?? new Decimal(0)).minus(debit?.abs() ?? new Decimal(0));
        }
        if (amount.isZero()) throw new StatementError('số tiền bằng 0');
        const fee = parseAmount(cell(r, col.fee), '.');
        const balance = parseAmount(cell(r, col.balance), '.');
        const raw: Record<string, string> = {};
        header.forEach((h, i) => (raw[h] = r[i] ?? ''));
        return {
          occurredOn: parseDate(cell(r, col.date)),
          amount: amountString(amount),
          description: cell(r, col.description),
          ref: cell(r, col.ref) || null,
          fee: fee && !fee.isZero() ? amountString(fee.abs()) : null,
          balanceAfter: balance ? amountString(balance) : null,
          raw,
        };
      } catch (e) {
        throw new StatementError(`${where}: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    return summarise(lines);
  },
};

/** Period from the line dates; closing balance from the last line that prints one. */
export function summarise(lines: StatementLine[]): ParsedStatement {
  const dates = lines.map((l) => l.occurredOn).sort();
  const last = [...lines].reverse().find((l) => l.balanceAfter !== null);
  return {
    lines,
    periodFrom: dates[0] ?? null,
    periodTo: dates.at(-1) ?? null,
    closing: last?.balanceAfter ? { onDate: dates.at(-1) ?? last.occurredOn, amount: last.balanceAfter } : null,
  };
}
