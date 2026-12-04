import { createHash } from 'node:crypto';
import type { StatementLine } from '@/src/import/types';
import { fold } from './text';

/**
 * external_id of each statement line (SPEC "Kiến trúc tích hợp"), scoped to the account:
 * - the bank's reference when there is one: "a<account>:ref:<ref>";
 * - otherwise sha256(account | date | amount | description | balance after) plus the line's rank
 *   among identical lines of the file: "a<account>:h:<hash>#<n>".
 * A reference repeated inside one file (a fee line sharing its payment's code) gets "#<n>" too.
 * Importing the same file again yields the same ids, so nothing new is stored.
 */
export function externalIds(accountId: number, lines: Pick<StatementLine, 'occurredOn' | 'amount' | 'description' | 'ref' | 'balanceAfter'>[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = l.ref?.trim()
      ? `a${accountId}:ref:${l.ref.trim()}`
      : `a${accountId}:h:${createHash('sha256')
          .update([accountId, l.occurredOn, l.amount, fold(l.description), l.balanceAfter ?? ''].join('|'))
          .digest('hex')
          .slice(0, 40)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if (l.ref?.trim()) return n === 0 ? base : `${base}#${n}`;
    return `${base}#${n}`;
  });
}
