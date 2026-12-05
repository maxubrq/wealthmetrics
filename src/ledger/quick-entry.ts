/**
 * Quick expense entry: the options a one-tap form offers and the entry it records.
 * Recording goes through recordTransaction like every other writer (CLAUDE.md rule 4).
 */
import type { Sql, Tx } from '@/src/db/client';
import { BUDGET_CATEGORIES } from '@/src/db/seed-tree';
import { getBook, listAccounts } from './accounts';
import { LedgerError } from './errors';
import { Decimal, toDb } from './money';
import { recordTransaction, type RecordResult } from './transactions';
import type { Account, IsoDate } from './types';

export interface QuickOptions {
  /** Leaf expense accounts of the personal book: used in the last 90 days first, then budget order. */
  categories: Account[];
  /** Cash-like assets and cards with a currency, not hidden or closed; most recently paid from first. */
  payAccounts: Account[];
  defaultCategoryId: number | null;
  defaultPayAccountId: number | null;
}

const EXCLUDED = ['Chi phí:Dự phòng nợ khó đòi', 'Chi phí:Phí và thuế đầu tư'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RECENT_DAYS = 90;

function excluded(path: string): boolean {
  return EXCLUDED.some((e) => path === e || path.startsWith(`${e}:`));
}

/** Position in the budget order; accounts outside it sort after, keeping tree order. */
function budgetRank(a: Account): number {
  const i = BUDGET_CATEGORIES.findIndex((c) => a.path === `Chi phí:${c}`);
  return i === -1 ? BUDGET_CATEGORIES.length : i;
}

export async function quickOptions(sql: Tx, opts: { today: IsoDate }): Promise<QuickOptions> {
  const book = await getBook(sql, 'personal');
  const all = await listAccounts(sql, { bookId: book.id });
  const hasChild = new Set(all.map((a) => a.parentId).filter((p): p is number => p !== null));
  const closed = new Set(
    (await sql<{ id: number }[]>`select id from wm_accounts where book_id = ${book.id} and closed_on is not null and closed_on <= ${opts.today}::date`).map((r) => r.id),
  );

  const leaves = all.filter((a) => a.type === 'expense' && !a.isPlaceholder && !hasChild.has(a.id) && !excluded(a.path));
  const pays = all.filter(
    (a) =>
      !a.isPlaceholder &&
      a.currency !== null &&
      !a.hidden &&
      !closed.has(a.id) &&
      ((a.type === 'asset' && ['bank', 'cash', 'wallet'].includes(a.subtype)) || (a.type === 'liability' && a.subtype === 'card')),
  );

  const catUse = new Map(
    (
      await sql<{ id: number; last: string }[]>`
        select p.account_id as id, max(t.occurred_on)::text as last
        from wm_postings p join wm_transactions t on t.id = p.transaction_id
        where t.status = 'posted' and p.account_id in ${sql(leaves.map((a) => a.id).concat(-1))}
          and t.occurred_on > ${opts.today}::date - ${RECENT_DAYS}::int and t.occurred_on <= ${opts.today}::date
        group by p.account_id`
    ).map((r) => [r.id, r.last]),
  );
  const payUse = new Map(
    (
      await sql<{ id: number; last: string }[]>`
        select p.account_id as id, max(t.occurred_on)::text as last
        from wm_postings p join wm_transactions t on t.id = p.transaction_id
        where t.status = 'posted' and p.account_id in ${sql(pays.map((a) => a.id).concat(-1))}
          and exists (
            select 1 from wm_postings q join wm_accounts x on x.id = q.account_id
            where q.transaction_id = t.id and x.type = 'expense')
        group by p.account_id`
    ).map((r) => [r.id, r.last]),
  );

  const byRecency = (use: Map<number, string>, tie: (a: Account, b: Account) => number) => (a: Account, b: Account) => {
    const ua = use.get(a.id);
    const ub = use.get(b.id);
    if (ua && ub && ua !== ub) return ua < ub ? 1 : -1;
    if (ua && !ub) return -1;
    if (!ua && ub) return 1;
    return tie(a, b);
  };
  const categories = [...leaves].sort(byRecency(catUse, (a, b) => budgetRank(a) - budgetRank(b)));
  const payAccounts = [...pays].sort(byRecency(payUse, (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));

  // The first of each list is the default: the most recently used one, or the first in order when none was used.
  return {
    categories,
    payAccounts,
    defaultCategoryId: categories[0]?.id ?? null,
    defaultPayAccountId: payAccounts[0]?.id ?? null,
  };
}

export async function recordQuickExpense(
  sql: Sql,
  input: { amount: Decimal; categoryAccountId: number; payAccountId: number; occurredOn: IsoDate; note?: string; idempotencyKey: string },
): Promise<RecordResult> {
  const key = input.idempotencyKey.trim();
  if (!key) throw new LedgerError('invalid_input', 'thiếu khoá chống ghi trùng');
  if (!ISO_DATE.test(input.occurredOn)) throw new LedgerError('invalid_input', `ngày không hợp lệ: ${input.occurredOn}`);
  toDb(input.amount);
  if (!input.amount.gt(0)) throw new LedgerError('invalid_input', 'số tiền phải lớn hơn 0');

  const [cat, pay] = await Promise.all(
    [input.categoryAccountId, input.payAccountId].map(async (id) => {
      const [a] = await sql<{ id: number; name: string; type: string; subtype: string; currency: string | null; isPlaceholder: boolean; bookId: number }[]>`
        select id, name, type, subtype, currency, is_placeholder as "isPlaceholder", book_id as "bookId" from wm_accounts where id = ${id}`;
      return a;
    }),
  );
  if (!cat) throw new LedgerError('invalid_input', 'không có hạng mục này');
  if (!pay) throw new LedgerError('invalid_input', 'không có tài khoản trả này');
  if (cat.type !== 'expense' || cat.isPlaceholder) throw new LedgerError('invalid_input', `"${cat.name}" không phải hạng mục chi`);
  if (pay.isPlaceholder || (pay.type !== 'asset' && pay.type !== 'liability')) {
    throw new LedgerError('invalid_input', `"${pay.name}" không phải tài khoản trả`);
  }
  if (!pay.currency) throw new LedgerError('invalid_input', `"${pay.name}" chưa có loại tiền`);
  const book = await getBook(sql, 'personal');
  if (cat.bookId !== book.id || pay.bookId !== book.id) throw new LedgerError('invalid_input', 'chỉ ghi chi tiêu trong sổ Cá nhân');

  return recordTransaction(sql, {
    bookId: book.id,
    occurredOn: input.occurredOn,
    description: input.note?.trim() || cat.name,
    source: 'quick',
    idempotencyKey: key,
    postings: [
      { accountId: cat.id, amount: input.amount, commodity: pay.currency },
      { accountId: pay.id, amount: input.amount.neg(), commodity: pay.currency },
    ],
  });
}
