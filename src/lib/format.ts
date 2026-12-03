/**
 * Number formats, DESIGN_STYLE.md §3.1. Two modes only:
 * - exact (default everywhere a person decides on the number): all digits, '.' thousands, ',' decimals;
 * - compact (chart axes and Δ chips only): nghìn / tr / tỷ.
 * Minus is U+2212. Amounts are Decimal or decimal strings, never JS numbers.
 */
import { Decimal } from '@/src/ledger/money';

export const MINUS = '−';

type Num = Decimal | string;
interface SignOpt {
  /** 'always' prefixes '+' on positive values (Δ context). */
  sign?: 'auto' | 'always';
}

const toDec = (v: Num) => (v instanceof Decimal ? v : new Decimal(v));

function group(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function signed(neg: boolean, zero: boolean, body: string, sign: SignOpt['sign']): string {
  if (zero) return body;
  if (neg) return MINUS + body;
  return sign === 'always' ? `+${body}` : body;
}

export function formatExact(v: Num, opts: SignOpt & { decimals?: number } = {}): string {
  const d = toDec(v);
  const dp = opts.decimals ?? 0;
  const fixed = d.abs().toFixed(dp, Decimal.ROUND_HALF_UP);
  const [int = '0', frac] = fixed.split('.');
  const body = frac ? `${group(int)},${frac}` : group(int);
  return signed(d.isNegative(), new Decimal(fixed).isZero(), body, opts.sign);
}

export function formatCompact(v: Num, opts: SignOpt = {}): string {
  const d = toDec(v);
  const abs = d.abs();
  let body: string;
  if (abs.lt(1000)) {
    body = abs.toFixed(0, Decimal.ROUND_HALF_UP);
  } else {
    const k = abs.div(1e3).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    const m = abs.div(1e6).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
    if (abs.lt(1e6) && k.lt(1000)) {
      body = `${k.toFixed(0)} nghìn`;
    } else if (m.lt(1000)) {
      body = `${m.toFixed(1).replace(/\.0$/, '').replace('.', ',')} tr`;
    } else {
      const [int = '0', frac = '00'] = abs.div(1e9).toFixed(2, Decimal.ROUND_HALF_UP).split('.');
      body = `${group(int)},${frac} tỷ`;
    }
  }
  const zero = body === '0';
  return signed(d.isNegative(), zero, body, opts.sign);
}

/** A ratio as a percentage with one decimal: 0.0711 → "7,1 %". */
export function formatPercent(ratio: Num, opts: SignOpt = {}): string {
  const p = toDec(ratio).times(100);
  return `${formatExact(p, { decimals: 1, ...opts })} %`;
}

/** '2026-12-03' → '03/12/2026'. */
export function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** '2026-12-03' → '03/12'. */
export function formatShortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
}

const SYMBOL: Record<string, string> = { VND: '₫', USD: '$' };
/** Unit shown after a figure: ₫, $, or the commodity code. */
export function unitOf(commodity: string): string {
  return SYMBOL[commodity] ?? commodity;
}

/** Decimals shown in tables and the ledger (§3.1: USD keeps cents in the ledger, VND none). */
export function tableDecimals(commodity: string): number {
  if (commodity === 'VND') return 0;
  if (commodity === 'USD') return 2;
  return 8;
}
