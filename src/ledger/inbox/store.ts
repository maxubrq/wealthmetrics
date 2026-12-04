/** Rows of the inbox tables, and the shared context the import pipeline works with. */
import type postgres from 'postgres';
import type { Tx } from '@/src/db/client';
import { listAccounts, listBooks } from '../accounts';
import type { Account, BookCode, IsoDate } from '../types';
import type { MatchRule } from './rules';

/** Serialises everything that pairs statement lines (import, recurring run, approval). */
export const INBOX_LOCK = 7_700_001;

export async function lockInbox(tx: Tx): Promise<void> {
  await tx`select pg_advisory_xact_lock(${INBOX_LOCK})`;
}

export type LineRole = 'event' | 'fee' | 'counter' | 'clearing';

/** One line of a proposed entry. `accountId` null = still to be chosen in the review inbox. */
export interface ProposalLine {
  accountId: number | null;
  amount: string;
  commodity: string;
  role: LineRole;
  memo?: string | null;
}

export type ProposalKind = 'single' | 'transfer' | 'recurring' | 'schedule';
export type ProposalStatus = 'pending' | 'approved' | 'skipped' | 'merged';

export interface RawEvent {
  id: number;
  source: string;
  externalId: string;
  accountId: number;
  occurredOn: IsoDate;
  amount: string;
  commodity: string;
  description: string;
  fee: string | null;
  balanceAfter: string | null;
  /** wm_raw_events.pair_with: null, 'none' or 'institution:<name>'. */
  pairWith: string | null;
  payload: Record<string, unknown>;
}

export const RAW_EVENT_COLUMNS = (sql: Tx) => sql`
  r.id, r.source, r.external_id as "externalId", r.account_id as "accountId", r.occurred_on as "occurredOn",
  trim_scale(r.amount)::text as amount, r.commodity, r.description, trim_scale(r.fee)::text as fee,
  trim_scale(r.balance_after)::text as "balanceAfter", r.pair_with as "pairWith", r.payload`;

export const json = (sql: Tx, v: unknown) => sql.json(v as postgres.JSONValue);

export async function loadRules(sql: Tx): Promise<MatchRule[]> {
  return sql<MatchRule[]>`
    select id, pattern, kind, source, account_id as "accountId", sign, counter_account_id as "counterAccountId",
           priority, auto_approve as "autoApprove", enabled
    from wm_match_rules where enabled order by priority, id`;
}

/** Accounts by id and by "book:path", loaded once per import. */
export class AccountIndex {
  private constructor(
    readonly byId: Map<number, Account>,
    private readonly byPath: Map<string, Account>,
    private readonly books: Map<BookCode, number>,
  ) {}

  static async load(sql: Tx): Promise<AccountIndex> {
    const all = await listAccounts(sql);
    const books = await listBooks(sql);
    return new AccountIndex(
      new Map(all.map((a) => [a.id, a])),
      new Map(all.map((a) => [`${a.bookId}:${a.path}`, a])),
      new Map(books.map((b) => [b.code, b.id])),
    );
  }

  bookId(code: BookCode): number | undefined {
    return this.books.get(code);
  }

  get(id: number): Account {
    const a = this.byId.get(id);
    if (!a) throw new Error(`account ${id} not loaded`);
    return a;
  }

  /** First leaf account that exists among `paths` in `bookId`. */
  find(bookId: number, ...paths: string[]): Account | null {
    for (const p of paths) {
      const a = this.byPath.get(`${bookId}:${p}`);
      if (a && !a.isPlaceholder) return a;
    }
    return null;
  }
}
