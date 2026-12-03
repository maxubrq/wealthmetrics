import type { Sql } from '@/src/db/client';
import { OPENING_EQUITY } from '@/src/db/seed-tree';
import { listAccounts } from './accounts';
import { LedgerError } from './errors';
import type { Decimal } from './money';
import { inTransaction, insertTransaction, type RecordResult } from './transactions';
import type { IsoDate } from './types';

/**
 * Starting balance of an account, offset against "Vốn chủ:Số dư đầu kỳ" of the same book.
 * One live opening entry per (account, commodity): to change it, reverse the old one first.
 * Liabilities are entered with their ledger sign (a 18.500.000 card debt is −18.500.000).
 */
export async function setOpeningBalance(
  sql: Sql,
  input: { accountId: number; amount: Decimal; commodity?: string; asOf: IsoDate; idempotencyKey?: string },
): Promise<RecordResult> {
  return inTransaction(sql, async (tx) => {
    const [acc] = await tx<{ bookId: number; currency: string | null }[]>`
      select book_id as "bookId", currency from wm_accounts where id = ${input.accountId}`;
    if (!acc) throw new LedgerError('not_found', `không có tài khoản ${input.accountId}`);
    const commodity = input.commodity ?? acc.currency;
    if (!commodity) throw new LedgerError('invalid_input', 'tài khoản đa tiền tệ: cần chọn loại tiền');
    if (input.amount.isZero()) throw new LedgerError('invalid_input', 'số dư đầu kỳ bằng 0, không cần ghi');

    const accounts = await listAccounts(tx, { bookId: acc.bookId });
    const account = accounts.find((a) => a.id === input.accountId);
    const equity = accounts.find((a) => a.path === `Vốn chủ:${OPENING_EQUITY}`);
    if (!account || !equity) throw new LedgerError('not_found', `sổ ${acc.bookId} thiếu Vốn chủ:${OPENING_EQUITY}`);

    const [live] = await tx<{ id: number }[]>`
      select t.id from wm_transactions t
      join wm_postings p on p.transaction_id = t.id
      where t.source = 'opening' and t.status = 'posted'
        and p.account_id = ${input.accountId} and p.commodity = ${commodity}
        and not exists (select 1 from wm_transactions r where r.reverses_id = t.id)
      limit 1`;
    if (live) {
      throw new LedgerError('invalid_input', `đã có số dư đầu kỳ (#${live.id}); đảo bút toán đó trước khi nhập lại`);
    }

    // Default key: deterministic for a double submit, but new once an earlier opening was reversed.
    const [{ prior } = { prior: 0 }] = await tx<{ prior: number }[]>`
      select count(distinct t.id)::int as prior from wm_transactions t
      join wm_postings p on p.transaction_id = t.id
      where t.source = 'opening' and p.account_id = ${input.accountId} and p.commodity = ${commodity}`;

    return insertTransaction(tx, {
      bookId: acc.bookId,
      occurredOn: input.asOf,
      description: `Số dư đầu kỳ · ${account.path.split(':').slice(1).join(' · ')}`,
      source: 'opening',
      idempotencyKey: input.idempotencyKey ?? `opening:${input.accountId}:${commodity}:${prior}`,
      status: 'posted',
      postings: [
        { accountId: input.accountId, amount: input.amount, commodity },
        { accountId: equity.id, amount: input.amount.negated(), commodity },
      ],
    });
  });
}
