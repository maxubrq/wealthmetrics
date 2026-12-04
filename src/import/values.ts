/** Cell readers shared by statement parsers. Amounts stay strings/Decimal, never Number. */
import { Decimal, toDb } from '@/src/ledger/money';
import { isIsoDate } from '@/src/lib/dates';
import { fold } from '@/src/ledger/inbox/text';
import { StatementError } from './types';

/**
 * Read an amount cell. `decimal` is the decimal mark of this statement; the other mark groups
 * thousands. Accepts a leading '-' or '−', a trailing '-', parentheses for negatives, currency
 * words and spaces. Empty cell → null.
 */
export function parseAmount(cell: string, decimal: '.' | ','): Decimal | null {
  let s = cell.replace(/[\s  ]/g, '').replace(/−/g, '-').replace(/(VND|USD|đ|₫|\$)/gi, '');
  if (s === '' || s === '-') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) s = s.slice(1);
  const group = decimal === '.' ? ',' : '.';
  const m = new RegExp(`^(\\d{1,3}(?:\\${group}\\d{3})+|\\d+)(?:\\${decimal}(\\d+))?$`).exec(s);
  if (!m) throw new StatementError(`không đọc được số tiền "${cell}"`);
  const value = new Decimal(`${m[1]?.split(group).join('')}${m[2] ? `.${m[2]}` : ''}`);
  return negative ? value.neg() : value;
}

/** Same, as the canonical string stored in the database. */
export function amountString(d: Decimal): string {
  return toDb(d);
}

/** 'YYYY-MM-DD', 'DD/MM/YYYY', 'DD-MM-YYYY' or 'DD.MM.YYYY', optionally followed by a time. */
export function parseDate(cell: string): string {
  const s = cell.trim();
  let iso: string | null = null;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
  if (m) iso = `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s.*)?$/.exec(s);
  if (m) iso = `${m[3]}-${m[2]?.padStart(2, '0')}-${m[1]?.padStart(2, '0')}`;
  if (!iso || !isIsoDate(iso)) throw new StatementError(`không đọc được ngày "${cell}"`);
  return iso;
}

/** Header cell as a key: folded, non-alphanumerics as '_' ("Số tiền (VND)" → "so_tien_vnd"). */
export function headerKey(cell: string): string {
  return fold(cell).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}
