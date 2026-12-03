import type { Sql } from '@/src/db/client';
import { LedgerError } from './errors';
import { getTransaction, inTransaction, insertTransaction, type RecordResult } from './transactions';
import type { IsoDate } from './types';

/**
 * Correct a posted entry by recording its mirror image: every line negated, `reverses_id` pointing
 * at the original. Idempotent: reversing the same entry again returns the existing reversal.
 * A reversal can itself be reversed (that restores the original effect).
 * The date defaults to the original's date, so reports for that period come out corrected.
 */
export async function reverseTransaction(
  sql: Sql,
  id: number,
  opts: { occurredOn?: IsoDate; description?: string } = {},
): Promise<RecordResult> {
  return inTransaction(sql, async (tx) => {
    const orig = await getTransaction(tx, id);
    if (orig.status !== 'posted') {
      throw new LedgerError('invalid_input', `bút toán #${id} là bản nháp; sửa hoặc xoá trực tiếp`);
    }
    return insertTransaction(tx, {
      bookId: orig.bookId,
      occurredOn: opts.occurredOn ?? orig.occurredOn,
      description: opts.description?.trim() || `Đảo bút toán #${id}: ${orig.description}`,
      payee: orig.payee,
      source: 'reversal',
      idempotencyKey: `reverse:${id}`,
      status: 'posted',
      reversesId: id,
      postings: orig.postings.map((p) => ({
        accountId: p.accountId,
        amount: p.amount.negated(),
        commodity: p.commodity,
        memo: p.memo,
      })),
    });
  });
}
