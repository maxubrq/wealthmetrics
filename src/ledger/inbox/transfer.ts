/** Internal transfer pairing rules (SPEC "Chuyển nội bộ"), pure. */
import { Decimal } from '../money';
import { fold } from './text';

export interface Leg {
  amount: Decimal;
  fee: Decimal | null;
}

/** Days between two ISO dates. */
export function dayDiff(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
}

/**
 * Whether a line whose statement says `pairWith` (wm_raw_events.pair_with) may be one half of a
 * transfer with `other`: 'none' never, 'institution:X' only when the account's institution or name
 * contains X or the reverse (case and accents ignored), null always.
 */
export function pairAllowed(pairWith: string | null, other: { institution: string | null; name: string }): boolean {
  if (pairWith === null) return true;
  if (pairWith === 'none') return false;
  const want = fold(pairWith.slice('institution:'.length)).replace(/\s+/g, '');
  return [other.institution, other.name].some((v) => {
    const have = fold(v ?? '').replace(/\s+/g, '');
    return have !== '' && (have.includes(want) || want.includes(have));
  });
}

export const TRANSFER_WINDOW_DAYS = 3;

/**
 * Whether an outgoing and an incoming line can be the two halves of one transfer, and the fee
 * between them: equal amounts (fee 0), or amounts that differ by exactly the fee printed on one
 * of the two lines. Null when they cannot pair.
 */
export function transferFee(out: Leg, inn: Leg): { fee: Decimal; on: 'out' | 'in' | null } | null {
  if (!out.amount.isNegative() || !inn.amount.isPositive()) return null;
  const gap = out.amount.abs().minus(inn.amount);
  if (gap.isZero()) return { fee: new Decimal(0), on: null };
  if (out.fee && gap.eq(out.fee)) return { fee: gap, on: 'out' };
  if (inn.fee && gap.eq(inn.fee)) return { fee: gap, on: 'in' };
  return null;
}
