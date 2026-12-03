/**
 * Money in the ledger: Postgres numeric(28,8) on the wire as a string, decimal.js in TS.
 * Never convert an amount to a JS number (CLAUDE.md rule 2).
 * Import Decimal from this module so the shared configuration applies.
 */
import Decimal from 'decimal.js';
import { LedgerError } from './errors';

Decimal.set({ precision: 60, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -40, toExpPos: 60 });

export { Decimal };

export interface Money {
  amount: Decimal;
  commodity: string;
}

export const SCALE = 8;
const MAX_INTEGER_DIGITS = 28 - SCALE;

/** Parse a canonical decimal string ("-1234.5", from Postgres or code). Throws on anything else. */
export function dec(value: string | Decimal): Decimal {
  if (value instanceof Decimal) return value;
  if (!/^[+-]?\d+(\.\d+)?$/.test(value.trim())) {
    throw new LedgerError('invalid_input', `not a decimal amount: "${value}"`);
  }
  return new Decimal(value.trim());
}

/** Validate that an amount fits numeric(28,8) exactly, and return its storage string. */
export function toDb(value: Decimal): string {
  if (!value.isFinite()) throw new LedgerError('invalid_input', 'amount must be finite');
  if (value.decimalPlaces() > SCALE) {
    throw new LedgerError('invalid_input', `amount ${value.toFixed()} has more than ${SCALE} decimal places`);
  }
  if (value.abs().truncated().toFixed().length > MAX_INTEGER_DIGITS) {
    throw new LedgerError('invalid_input', `amount ${value.toFixed()} is too large`);
  }
  return value.toFixed();
}

/**
 * Parse an amount typed by a person, Vietnamese style: '.' groups thousands, ',' marks decimals,
 * '−' (U+2212) or '-' for negative, optional leading '+'. Spaces are ignored.
 * "5.000.000" → 5000000, "9.214,60" → 9214.6, "1234,5" → 1234.5.
 * Rejects "1.5" (a '.' group that is not 3 digits) so a decimal point typed by mistake is caught.
 */
export function parseUserAmount(input: string): Decimal {
  const s = input.replace(/[\s  ]/g, '').replace(/−/g, '-');
  const m = /^([+-]?)(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/.exec(s);
  if (!m) throw new LedgerError('invalid_input', `không đọc được số tiền "${input}"`);
  const [, sign, int = '', frac] = m;
  return new Decimal(`${sign === '-' ? '-' : ''}${int.replace(/\./g, '')}${frac ? `.${frac}` : ''}`);
}

/** Sum amounts grouped by key, exactly. */
export function sumBy<T>(items: T[], key: (t: T) => string, amount: (t: T) => Decimal): Map<string, Decimal> {
  const out = new Map<string, Decimal>();
  for (const it of items) {
    const k = key(it);
    out.set(k, (out.get(k) ?? new Decimal(0)).plus(amount(it)));
  }
  return out;
}
