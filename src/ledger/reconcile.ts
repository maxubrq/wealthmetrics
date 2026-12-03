import type { Tx } from '@/src/db/client';
import { listAccounts } from './accounts';
import { balances } from './balances';
import { LedgerError } from './errors';
import { Decimal, dec, toDb } from './money';
import { type Account, type IsoDate, isReconcilable } from './types';

/** Record the balance shown on a statement at the end of `onDate`. Same day again replaces it. */
export async function addBalanceAssertion(
  sql: Tx,
  input: { accountId: number; onDate: IsoDate; amount: Decimal; commodity?: string; note?: string | null },
): Promise<void> {
  const [acc] = await sql<{ currency: string | null; isPlaceholder: boolean }[]>`
    select currency, is_placeholder as "isPlaceholder" from wm_accounts where id = ${input.accountId}`;
  if (!acc) throw new LedgerError('not_found', `không có tài khoản ${input.accountId}`);
  if (acc.isPlaceholder) throw new LedgerError('invalid_input', 'tài khoản cha không có sao kê');
  const commodity = input.commodity ?? acc.currency;
  if (!commodity) throw new LedgerError('invalid_input', 'tài khoản đa tiền tệ: cần chọn loại tiền');
  if (acc.currency && acc.currency !== commodity) {
    throw new LedgerError('invalid_input', `tài khoản chỉ có ${acc.currency}`);
  }
  await sql`
    insert into wm_balance_assertions (account_id, on_date, amount, commodity, note)
    values (${input.accountId}, ${input.onDate}, ${toDb(input.amount)}, ${commodity}, ${input.note ?? null})
    on conflict (account_id, commodity, on_date)
    do update set amount = excluded.amount, note = excluded.note`;
}

export type ReconcileStatus = 'matched' | 'mismatch' | 'none';

export interface ReconcileRow {
  account: Account;
  commodity: string;
  /** Ledger balance at the end of `asOf`. */
  ledger: Decimal;
  statement: {
    onDate: IsoDate;
    amount: Decimal;
    /** Ledger balance at the end of the statement date. */
    ledgerAtDate: Decimal;
    /** statement − ledger at that date; non-zero means something is missing from the ledger. */
    diff: Decimal;
  } | null;
  status: ReconcileStatus;
}

/**
 * Compare every real account (bank, cash, card, wallet, deposit, borrowed loan) with its latest
 * statement balance on or before `asOf`.
 */
export async function reconcile(sql: Tx, opts: { asOf: IsoDate; bookId?: number }): Promise<ReconcileRow[]> {
  const accounts = (await listAccounts(sql, opts.bookId === undefined ? {} : { bookId: opts.bookId })).filter(
    isReconcilable,
  );
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.id);

  const latest = await sql<{ accountId: number; commodity: string; onDate: string; amount: string }[]>`
    select distinct on (account_id, commodity)
           account_id as "accountId", commodity, on_date as "onDate", amount::text as amount
    from wm_balance_assertions
    where account_id in ${sql(ids)} and on_date <= ${opts.asOf}
    order by account_id, commodity, on_date desc`;

  // Ledger balance at each statement date, in one query.
  const atDate = new Map<string, Decimal>();
  if (latest.length) {
    const rows = await sql<{ accountId: number; commodity: string; amount: string }[]>`
      select a.account_id as "accountId", a.commodity, coalesce(sum(p.amount), 0)::text as amount
      from (select distinct on (account_id, commodity) account_id, commodity, on_date
            from wm_balance_assertions
            where account_id in ${sql(ids)} and on_date <= ${opts.asOf}
            order by account_id, commodity, on_date desc) a
      left join (wm_postings p join wm_transactions t on t.id = p.transaction_id and t.status = 'posted')
        on p.account_id = a.account_id and p.commodity = a.commodity and t.occurred_on <= a.on_date
      group by a.account_id, a.commodity`;
    for (const r of rows) atDate.set(`${r.accountId}|${r.commodity}`, dec(r.amount));
  }

  const now = await balances(sql, { asOf: opts.asOf, accountIds: ids });
  const nowMap = new Map(now.map((b) => [`${b.accountId}|${b.commodity}`, b.amount]));
  const stmtMap = new Map(latest.map((s) => [`${s.accountId}|${s.commodity}`, s]));

  const out: ReconcileRow[] = [];
  for (const account of accounts) {
    const commodities = new Set<string>();
    if (account.currency) commodities.add(account.currency);
    for (const k of [...nowMap.keys(), ...stmtMap.keys()]) {
      const [id, c] = k.split('|');
      if (id === String(account.id) && c) commodities.add(c);
    }
    for (const commodity of commodities) {
      const key = `${account.id}|${commodity}`;
      const ledger = nowMap.get(key) ?? new Decimal(0);
      const s = stmtMap.get(key);
      if (!s) {
        out.push({ account, commodity, ledger, statement: null, status: 'none' });
        continue;
      }
      const amount = dec(s.amount);
      const ledgerAtDate = atDate.get(key) ?? new Decimal(0);
      const diff = amount.minus(ledgerAtDate);
      out.push({
        account,
        commodity,
        ledger,
        statement: { onDate: s.onDate, amount, ledgerAtDate, diff },
        status: diff.isZero() ? 'matched' : 'mismatch',
      });
    }
  }
  return out;
}
