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
    // Lots follow their entries: a lot or a sale counts while its entry is not reversed. Reversing a
    // reversal of a trade would bring the entry back but not the lot, and reversing a purchase whose
    // lot was partly sold would leave a sale without a lot.
    const [trade] = await tx<{ reversesTrade: boolean; soldFrom: boolean }[]>`
      select exists (select 1 from wm_transactions t where t.id = ${id} and t.reverses_id is not null and (
               exists (select 1 from wm_lots l where l.transaction_id = t.reverses_id)
               or exists (select 1 from wm_lot_disposals d where d.transaction_id = t.reverses_id))) as "reversesTrade",
             exists (select 1 from wm_lots l join wm_lot_disposals d on d.lot_id = l.id
                     join wm_transactions dt on dt.id = d.transaction_id and dt.status = 'posted'
                     where l.transaction_id = ${id}
                       and not exists (select 1 from wm_transactions r where r.reverses_id = dt.id and r.status = 'posted')) as "soldFrom"`;
    if (trade?.reversesTrade) {
      throw new LedgerError('invalid_input', `bút toán #${id} đảo một lệnh mua/bán; ghi lại lệnh đó thay vì đảo bút toán đảo`);
    }
    if (trade?.soldFrom) {
      throw new LedgerError('invalid_input', `lô của lệnh mua #${id} đã bán một phần; đảo các lệnh bán trước`);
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
