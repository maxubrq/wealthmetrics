import type { Tx } from '@/src/db/client';
import { Decimal, dec } from './money';
import type { Account, IsoDate } from './types';

export interface BalanceRow {
  accountId: number;
  commodity: string;
  amount: Decimal;
}

/** Commodity → amount. */
export type Amounts = Map<string, Decimal>;

/**
 * Balance per (account, commodity) at the end of `asOf`: the sum of posted lines with
 * occurred_on ≤ asOf. Drafts never count. Summing is done by Postgres (exact numeric).
 */
export async function balances(
  sql: Tx,
  opts: { asOf: IsoDate; bookId?: number; accountIds?: number[] },
): Promise<BalanceRow[]> {
  const rows = await sql<{ accountId: number; commodity: string; amount: string }[]>`
    select p.account_id as "accountId", p.commodity, sum(p.amount)::text as amount
    from wm_postings p
    join wm_transactions t on t.id = p.transaction_id
    join wm_accounts a on a.id = p.account_id
    where t.status = 'posted' and t.occurred_on <= ${opts.asOf}
      ${opts.bookId === undefined ? sql`` : sql`and a.book_id = ${opts.bookId}`}
      ${opts.accountIds === undefined ? sql`` : sql`and p.account_id in ${sql(opts.accountIds.length ? opts.accountIds : [-1])}`}
    group by p.account_id, p.commodity
    having sum(p.amount) <> 0
    order by p.account_id, p.commodity`;
  return rows.map((r) => ({ ...r, amount: dec(r.amount) }));
}

/** Balance of one account in one commodity at the end of `asOf`. */
export async function balanceOf(sql: Tx, accountId: number, commodity: string, asOf: IsoDate): Promise<Decimal> {
  const rows = await balances(sql, { asOf, accountIds: [accountId] });
  return rows.find((r) => r.commodity === commodity)?.amount ?? new Decimal(0);
}

/** Per account: its own balance plus all descendants', per commodity. */
export function rollup(accounts: Account[], rows: BalanceRow[]): Map<number, Amounts> {
  const parentOf = new Map(accounts.map((a) => [a.id, a.parentId]));
  const out = new Map<number, Amounts>(accounts.map((a) => [a.id, new Map()]));
  for (const r of rows) {
    let id: number | null | undefined = r.accountId;
    while (id !== null && id !== undefined) {
      const m = out.get(id) ?? new Map<string, Decimal>();
      m.set(r.commodity, (m.get(r.commodity) ?? new Decimal(0)).plus(r.amount));
      out.set(id, m);
      id = parentOf.get(id);
    }
  }
  return out;
}
