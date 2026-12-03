import type { Sql } from '@/src/db/client';
import { getBook, listAccounts, type Account, type Book } from '@/src/ledger';

export interface Fixture {
  personal: Book;
  business: Book;
  accounts: Account[];
  acc: (book: 'personal' | 'business', path: string) => Account;
}

/** Load both books and every account once; look accounts up by path synchronously. */
export async function loadFixture(sql: Sql): Promise<Fixture> {
  const personal = await getBook(sql, 'personal');
  const business = await getBook(sql, 'business');
  const accounts = await listAccounts(sql);
  return {
    personal,
    business,
    accounts,
    acc: (book, path) => {
      const bookId = book === 'personal' ? personal.id : business.id;
      const a = accounts.find((x) => x.bookId === bookId && x.path === path);
      if (!a) throw new Error(`no account ${book}:${path}`);
      return a;
    },
  };
}

/**
 * Write an entry with plain SQL, bypassing src/ledger and its pre-checks, the way a buggy
 * adapter or a person in psql would. Postgres alone must hold the invariants.
 */
export async function insertRaw(
  sql: Sql,
  t: { bookId: number; occurredOn?: string; description: string; status?: 'draft' | 'posted'; lines: [number, string, string][] },
): Promise<number> {
  return (await sql.begin(async (tx) => {
    const [row] = await tx<{ id: number }[]>`
      insert into wm_transactions (book_id, occurred_on, description, source)
      values (${t.bookId}, ${t.occurredOn ?? '2026-01-01'}, ${t.description}, 'raw') returning id`;
    if (!row) throw new Error('no row');
    let n = 1;
    for (const [accountId, amount, commodity] of t.lines) {
      await tx`insert into wm_postings (transaction_id, line_no, account_id, amount, commodity)
               values (${row.id}, ${n++}, ${accountId}, ${amount}, ${commodity})`;
    }
    if ((t.status ?? 'posted') === 'posted') await tx`update wm_transactions set status = 'posted' where id = ${row.id}`;
    return row.id;
  })) as number;
}
