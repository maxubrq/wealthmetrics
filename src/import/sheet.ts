/** Helpers for statements laid out as spreadsheets (header block, a table, a summary). */
import { fold } from '@/src/ledger/inbox/text';
import { Decimal } from '@/src/ledger/money';
import { StatementError, type StatementLine } from './types';
import { parseAmount, parseDate } from './values';
import { decodeText, parseCsv } from './csv';
import { cellText, readXlsx, type XlsxCell, type XlsxRows } from './xlsx';

/**
 * The statement as a grid of cells, from .xlsx or from a CSV export of the same sheet (Google
 * Sheets "File → Download → CSV", Excel "Save as CSV"): CSV cells are text, which the parsers
 * read the same way as text cells of the workbook.
 */
export function readGrid(bytes: Uint8Array): XlsxRows {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes);
  return parseCsv(decodeText(bytes)).map((row) =>
    row.map((v) => (v.trim() === '' ? null : { value: v, numeric: false, date: false })),
  );
}

/** readGrid for detection: any unreadable file is simply "not this format". */
export function tryGrid(bytes: Uint8Array): XlsxRows | null {
  try {
    return readGrid(bytes);
  } catch {
    return null;
  }
}

/** Folded text of a cell ("Số dư đầu kỳ/ Opening balance" → "so du dau ky/ opening balance"). */
export const ftext = (c: XlsxCell | null | undefined) => fold(cellText(c));

/** Strip the ": " some banks put in front of header values, and a trailing currency code. */
const clean = (s: string) => s.replace(/^\s*:\s*/, '').replace(/\s*(VND|USD)\s*$/i, '').trim();

/** An amount cell: numbers as Excel stored them (exact, "6.3840885E7" included), text with `decimal`. */
export function cellAmount(c: XlsxCell | null | undefined, decimal: '.' | ',' = '.'): Decimal | null {
  if (!c) return null;
  if (c.numeric && !c.date) return new Decimal(c.value);
  return parseAmount(clean(c.value), decimal);
}

export function cellDate(c: XlsxCell | null | undefined): string {
  return parseDate(clean(cellText(c)));
}

export const isDateCell = (c: XlsxCell | null | undefined) => /^\s*:?\s*\d{1,2}\/\d{1,2}\/\d{4}\b/.test(cellText(c));

/** Index of the first row with a cell whose folded text starts with `label`. */
export function findRow(rows: XlsxRows, label: string, from = 0): number {
  for (let i = from; i < rows.length; i++) if (rows[i]?.some((c) => ftext(c).startsWith(label))) return i;
  return -1;
}

/** The first non-empty cell after the cell labelled `label` (header blocks: "Loại tiền: | VND"). */
export function valueAfter(rows: XlsxRows, label: string): XlsxCell | null {
  for (const row of rows) {
    const i = row.findIndex((c) => ftext(c).startsWith(label));
    if (i < 0) continue;
    for (let j = i + 1; j < row.length; j++) if (row[j] && cellText(row[j]) !== '') return row[j] ?? null;
  }
  return null;
}

/** Column index of the header cell matching `test` in `row`. */
export function column(row: (XlsxCell | null)[], test: (folded: string) => boolean): number | undefined {
  const i = row.findIndex((c) => c !== null && c !== undefined && test(ftext(c)));
  return i < 0 ? undefined : i;
}

/**
 * Opening + lines must equal closing, and each printed running balance must follow: catches a
 * misread column or a skipped line before anything reaches the database.
 */
export function checkBalances(opening: Decimal | null, lines: StatementLine[], closing: Decimal | null): void {
  let running = opening;
  for (const [i, l] of lines.entries()) {
    if (running !== null) running = running.plus(l.amount);
    if (l.balanceAfter !== null) {
      if (running !== null && !running.eq(l.balanceAfter)) {
        throw new StatementError(`số dư sau dòng ${i + 1} (${l.occurredOn}) là ${l.balanceAfter}, cộng dồn ra ${running.toFixed()}`);
      }
      running = new Decimal(l.balanceAfter);
    }
  }
  if (opening !== null && closing !== null && running !== null && !running.eq(closing)) {
    throw new StatementError(`số dư đầu kỳ cộng các dòng ra ${running.toFixed()}, sao kê ghi cuối kỳ ${closing.toFixed()}`);
  }
}

/** Raw cells of a row by header name, for the raw event's payload. */
export function rawOf(header: (XlsxCell | null)[], row: (XlsxCell | null)[]): Record<string, string> {
  const out: Record<string, string> = {};
  header.forEach((h, i) => {
    const v = cellText(row[i]);
    if (h && v) out[cellText(h).split('\n')[0]?.trim() ?? `col${i}`] = v;
  });
  return out;
}
