/**
 * Recording entries. This is the only code that writes wm_transactions / wm_postings
 * (CLAUDE.md rule 4). Postgres re-checks every invariant at commit; the checks here exist to
 * give readable errors before the round trip.
 */
import type { Sql, Tx } from '@/src/db/client';
import { LedgerError, translateDbError } from './errors';
import { Decimal, dec, sumBy, toDb } from './money';
import type { IsoDate, TxnStatus } from './types';

export interface PostingInput {
  accountId: number;
  amount: Decimal | string;
  commodity: string;
  memo?: string | null;
}

export interface TransactionInput {
  /** The book the entry is made from; defaults to the book of the first line's account. */
  bookId?: number;
  occurredOn: IsoDate;
  description: string;
  payee?: string | null;
  /** Where the entry came from: 'manual', 'opening', 'reversal', 'csv:techcombank', 'paddle'… */
  source: string;
  /** With `source`, makes the call idempotent: a repeat returns the first entry. */
  idempotencyKey?: string | null;
  status?: TxnStatus;
  reversesId?: number | null;
  postings: PostingInput[];
}

export interface RecordResult {
  id: number;
  /** False when (source, idempotencyKey) already existed and nothing was written. */
  created: boolean;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface NormalPosting {
  accountId: number;
  amount: Decimal;
  commodity: string;
  memo: string | null;
}

function normalise(input: TransactionInput): NormalPosting[] {
  if (!ISO_DATE.test(input.occurredOn)) {
    throw new LedgerError('invalid_input', `ngày không hợp lệ: ${input.occurredOn}`);
  }
  if (!input.description.trim()) throw new LedgerError('invalid_input', 'thiếu diễn giải');
  if (!input.source.trim()) throw new LedgerError('invalid_input', 'thiếu nguồn');
  return input.postings.map((p, i) => {
    const amount = typeof p.amount === 'string' ? dec(p.amount) : p.amount;
    toDb(amount);
    if (amount.isZero()) throw new LedgerError('invalid_input', `dòng ${i + 1}: số tiền bằng 0`);
    if (!p.commodity) throw new LedgerError('invalid_input', `dòng ${i + 1}: thiếu loại tiền`);
    return { accountId: p.accountId, amount, commodity: p.commodity, memo: p.memo?.trim() || null };
  });
}

/** Pre-check the same rules Postgres enforces, for posted entries. */
async function precheck(tx: Tx, postings: NormalPosting[], status: TxnStatus): Promise<Map<number, { bookId: number }>> {
  const ids = [...new Set(postings.map((p) => p.accountId))];
  if (ids.length === 0) {
    if (status === 'posted') throw new LedgerError('unbalanced', 'bút toán cần ít nhất 2 dòng');
    return new Map();
  }
  const accounts = await tx<
    { id: number; bookId: number; name: string; currency: string | null; isPlaceholder: boolean }[]
  >`select id, book_id as "bookId", name, currency, is_placeholder as "isPlaceholder"
    from wm_accounts where id in ${tx(ids)}`;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  postings.forEach((p, i) => {
    const a = byId.get(p.accountId);
    if (!a) throw new LedgerError('not_found', `dòng ${i + 1}: không có tài khoản ${p.accountId}`);
    if (a.isPlaceholder) throw new LedgerError('posting_rule', `dòng ${i + 1}: "${a.name}" là tài khoản cha`);
    if (a.currency && a.currency !== p.commodity) {
      throw new LedgerError('posting_rule', `dòng ${i + 1}: "${a.name}" chỉ nhận ${a.currency}`);
    }
  });
  if (status !== 'posted') return byId;
  if (postings.length < 2) throw new LedgerError('unbalanced', 'bút toán cần ít nhất 2 dòng');
  const sums = sumBy(
    postings,
    (p) => `${byId.get(p.accountId)?.bookId}|${p.commodity}`,
    (p) => p.amount,
  );
  for (const [key, total] of sums) {
    if (!total.isZero()) {
      const commodity = key.split('|')[1];
      throw new LedgerError('unbalanced', `bút toán lệch ${total.toFixed()} ${commodity}`);
    }
  }
  return byId;
}

/** Insert inside an open database transaction. Callers outside src/ledger use recordTransaction. */
export async function insertTransaction(tx: Tx, input: TransactionInput): Promise<RecordResult> {
  const status = input.status ?? 'posted';
  const postings = normalise(input);
  const accounts = await precheck(tx, postings, status);
  const bookId = input.bookId ?? accounts.get(postings[0]?.accountId ?? -1)?.bookId;
  if (bookId === undefined) throw new LedgerError('invalid_input', 'bút toán chưa có dòng nào');

  const key = input.idempotencyKey ?? null;
  const [row] = await tx<{ id: number }[]>`
    insert into wm_transactions (book_id, occurred_on, status, description, payee, source, idempotency_key, reverses_id)
    values (${bookId}, ${input.occurredOn}, 'draft', ${input.description.trim()}, ${input.payee?.trim() || null},
            ${input.source}, ${key}, ${input.reversesId ?? null})
    on conflict (source, idempotency_key) do nothing
    returning id`;
  if (!row) {
    const [existing] = await tx<{ id: number }[]>`
      select id from wm_transactions where source = ${input.source} and idempotency_key = ${key}`;
    if (!existing) throw new Error('idempotency conflict without an existing row');
    return { id: existing.id, created: false };
  }

  await insertPostings(tx, row.id, postings);
  if (status === 'posted') {
    await tx`update wm_transactions set status = 'posted' where id = ${row.id}`;
  }
  return { id: row.id, created: true };
}

async function insertPostings(tx: Tx, transactionId: number, postings: NormalPosting[]): Promise<void> {
  if (postings.length === 0) return;
  const rows = postings.map((p, i) => ({
    transaction_id: transactionId,
    line_no: i + 1,
    account_id: p.accountId,
    amount: toDb(p.amount),
    commodity: p.commodity,
    memo: p.memo,
  }));
  await tx`insert into wm_postings ${tx(rows, 'transaction_id', 'line_no', 'account_id', 'amount', 'commodity', 'memo')}`;
}

/** Run `fn` in its own database transaction and translate invariant violations (raised at COMMIT). */
export async function inTransaction<T>(sql: Sql, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return (await sql.begin(fn)) as T;
  } catch (e) {
    return translateDbError(e);
  }
}

/** Record an entry, posted by default. Idempotent on (source, idempotencyKey). */
export async function recordTransaction(sql: Sql, input: TransactionInput): Promise<RecordResult> {
  return inTransaction(sql, (tx) => insertTransaction(tx, input));
}

/** Post a draft. Postgres checks the balance at commit. */
export async function postDraft(sql: Sql, id: number): Promise<void> {
  await inTransaction(sql, async (tx) => {
    const r = await tx`update wm_transactions set status = 'posted' where id = ${id} and status = 'draft'`;
    if (r.count === 0) throw new LedgerError('not_found', `không có bản nháp #${id}`);
  });
}

/** Replace a draft's header and lines. Posted entries are rejected by Postgres. */
export async function updateDraft(
  sql: Sql,
  id: number,
  input: Omit<TransactionInput, 'status' | 'idempotencyKey' | 'source' | 'bookId'> & { bookId: number },
): Promise<void> {
  await inTransaction(sql, async (tx) => {
    const postings = normalise({ ...input, source: 'draft' });
    await precheck(tx, postings, 'draft');
    const r = await tx`
      update wm_transactions
      set book_id = ${input.bookId}, occurred_on = ${input.occurredOn}, description = ${input.description.trim()},
          payee = ${input.payee?.trim() || null}
      where id = ${id}`;
    if (r.count === 0) throw new LedgerError('not_found', `không có bút toán #${id}`);
    await tx`delete from wm_postings where transaction_id = ${id}`;
    await insertPostings(tx, id, postings);
  });
}

export async function deleteDraft(sql: Sql, id: number): Promise<void> {
  await inTransaction(sql, async (tx) => {
    const r = await tx`delete from wm_transactions where id = ${id}`;
    if (r.count === 0) throw new LedgerError('not_found', `không có bút toán #${id}`);
  });
}

export interface PostingView {
  lineNo: number;
  accountId: number;
  bookId: number;
  amount: Decimal;
  commodity: string;
  memo: string | null;
}

export interface TransactionView {
  id: number;
  bookId: number;
  occurredOn: IsoDate;
  recordedAt: Date;
  status: TxnStatus;
  description: string;
  payee: string | null;
  source: string;
  reversesId: number | null;
  /** Id of the entry that reverses this one, if any. */
  reversedById: number | null;
  postings: PostingView[];
}

interface TxnRow extends Omit<TransactionView, 'postings'> {
  postings: { lineNo: number; accountId: number; bookId: number; amount: string; commodity: string; memo: string | null }[];
}

/** Latest entries first, with their lines. */
export async function listTransactions(
  sql: Tx,
  opts: { limit?: number; id?: number } = {},
): Promise<TransactionView[]> {
  const rows = await sql<TxnRow[]>`
    select t.id, t.book_id as "bookId", t.occurred_on as "occurredOn", t.recorded_at as "recordedAt",
           t.status, t.description, t.payee, t.source, t.reverses_id as "reversesId",
           r.id as "reversedById",
           coalesce((
             select json_agg(json_build_object(
                      'lineNo', p.line_no, 'accountId', p.account_id, 'bookId', a.book_id,
                      'amount', p.amount::text, 'commodity', p.commodity, 'memo', p.memo)
                    order by p.line_no)
             from wm_postings p join wm_accounts a on a.id = p.account_id
             where p.transaction_id = t.id), '[]') as postings
    from wm_transactions t
    left join wm_transactions r on r.reverses_id = t.id
    ${opts.id === undefined ? sql`` : sql`where t.id = ${opts.id}`}
    order by t.occurred_on desc, t.id desc
    limit ${opts.limit ?? 200}`;
  return rows.map((r) => ({ ...r, postings: r.postings.map((p) => ({ ...p, amount: dec(p.amount) })) }));
}

export async function getTransaction(sql: Tx, id: number): Promise<TransactionView> {
  const [t] = await listTransactions(sql, { id, limit: 1 });
  if (!t) throw new LedgerError('not_found', `không có bút toán #${id}`);
  return t;
}
