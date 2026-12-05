import type { Tx } from '@/src/db/client';
import { LedgerError, translateDbError } from './errors';
import { Decimal } from './money';
import type { Account, AccountSubtype, Book, BookCode } from './types';

interface AccountRow {
  id: number;
  bookId: number;
  parentId: number | null;
  name: string;
  type: Account['type'];
  subtype: AccountSubtype;
  currency: string | null;
  institution: string | null;
  isPlaceholder: boolean;
  hidden: boolean;
  sortOrder: number;
  creditLimit: string | null;
}

export async function listBooks(sql: Tx): Promise<Book[]> {
  return sql<Book[]>`
    select id, code, name, base_currency as "baseCurrency" from wm_books order by id`;
}

export async function getBook(sql: Tx, code: BookCode): Promise<Book> {
  const [book] = await sql<Book[]>`
    select id, code, name, base_currency as "baseCurrency" from wm_books where code = ${code}`;
  if (!book) throw new LedgerError('not_found', `book ${code} not found`);
  return book;
}

/** All accounts with their full path, in tree order (parents before children, by sort order). */
export async function listAccounts(sql: Tx, opts: { bookId?: number } = {}): Promise<Account[]> {
  const rows = await sql<AccountRow[]>`
    select id, book_id as "bookId", parent_id as "parentId", name, type, subtype, currency, institution,
           is_placeholder as "isPlaceholder", hidden, sort_order as "sortOrder", credit_limit::text as "creditLimit"
    from wm_accounts
    ${opts.bookId === undefined ? sql`` : sql`where book_id = ${opts.bookId}`}
    order by book_id, sort_order, id`;
  return withPaths(rows);
}

function withPaths(rows: AccountRow[]): Account[] {
  const byParent = new Map<number | null, AccountRow[]>();
  for (const r of rows) {
    const list = byParent.get(r.parentId) ?? [];
    list.push(r);
    byParent.set(r.parentId, list);
  }
  const out: Account[] = [];
  const walk = (parentId: number | null, prefix: string) => {
    for (const r of byParent.get(parentId) ?? []) {
      const path = prefix ? `${prefix}:${r.name}` : r.name;
      out.push({ ...r, path, creditLimit: r.creditLimit === null ? null : new Decimal(r.creditLimit).toFixed() });
      walk(r.id, path);
    }
  };
  // Roots per book come out grouped because rows are ordered by book_id first.
  walk(null, '');
  return out;
}

/** Find an account by book and path, e.g. ('personal', 'Tài sản:Tiền:Techcombank'). */
export async function accountByPath(sql: Tx, book: BookCode, path: string): Promise<Account> {
  const b = await getBook(sql, book);
  const acc = (await listAccounts(sql, { bookId: b.id })).find((a) => a.path === path);
  if (!acc) throw new LedgerError('not_found', `account ${book}:${path} not found`);
  return acc;
}

export interface NewAccount {
  parentId: number;
  name: string;
  subtype?: AccountSubtype;
  currency?: string | null;
  institution?: string | null;
  openedOn?: string | null;
  /** Credit cards only (subtype 'card'). */
  creditLimit?: Decimal | null;
}

/** A card limit is only for credit cards and never negative. */
function checkLimit(limit: Decimal | null | undefined, subtype: AccountSubtype): void {
  if (limit === undefined || limit === null) return;
  if (subtype !== 'card') throw new LedgerError('invalid_input', 'chỉ thẻ tín dụng mới có hạn mức');
  if (limit.isNegative()) throw new LedgerError('invalid_input', 'hạn mức không được âm');
}

/** Add a leaf account under a placeholder parent; book and type come from the parent. */
export async function createAccount(sql: Tx, input: NewAccount): Promise<Account> {
  const name = checkName(input.name);
  const [parent] = await sql<AccountRow[]>`
    select id, book_id as "bookId", type, subtype, is_placeholder as "isPlaceholder"
    from wm_accounts where id = ${input.parentId}`;
  if (!parent) throw new LedgerError('not_found', `parent account ${input.parentId} not found`);
  checkLimit(input.creditLimit, input.subtype ?? parent.subtype);
  try {
    const [row] = await sql<{ id: number }[]>`
      insert into wm_accounts (book_id, parent_id, name, type, subtype, currency, institution, opened_on, credit_limit, sort_order)
      values (${parent.bookId}, ${parent.id}, ${name}, ${parent.type}, ${input.subtype ?? parent.subtype},
              ${input.currency ?? null}, ${input.institution ?? null}, ${input.openedOn ?? null}, ${input.creditLimit?.toFixed() ?? null},
              (select coalesce(max(sort_order) + 1, 0) from wm_accounts where parent_id = ${parent.id}))
      returning id`;
    if (!row) throw new Error('insert returned nothing');
    const acc = (await listAccounts(sql, { bookId: parent.bookId })).find((a) => a.id === row.id);
    if (!acc) throw new Error('account vanished after insert');
    return acc;
  } catch (e) {
    if (typeof e === 'object' && e && 'code' in e && (e as { code: string }).code === '23505') {
      throw new LedgerError('invalid_input', `đã có tài khoản "${name}" ở đây`, { cause: e });
    }
    return translateDbError(e);
  }
}

function checkName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new LedgerError('invalid_input', 'tên tài khoản trống');
  if (name.includes(':')) throw new LedgerError('invalid_input', 'tên tài khoản không được chứa ":"');
  return name;
}

export interface AccountPatch {
  name?: string;
  institution?: string | null;
  /** Only while the account has no postings (Postgres also refuses a currency its postings break). */
  currency?: string | null;
  hidden?: boolean;
  /** Credit cards only; null clears it. */
  creditLimit?: Decimal | null;
}

/**
 * Edit what SPEC allows on an account: rename, institution, currency (no postings yet), hide/show.
 * A parent cannot be hidden, and neither can an account whose balance is not zero in every
 * commodity: hidden money would vanish from the screens while still counting in net worth.
 */
export async function updateAccount(sql: Tx, id: number, patch: AccountPatch): Promise<Account> {
  const [cur] = await sql<AccountRow[]>`
    select id, book_id as "bookId", subtype, currency, is_placeholder as "isPlaceholder" from wm_accounts where id = ${id}`;
  if (!cur) throw new LedgerError('not_found', `không có tài khoản ${id}`);
  checkLimit(patch.creditLimit, cur.subtype);

  const name = patch.name === undefined ? undefined : checkName(patch.name);
  const institution = patch.institution === undefined ? undefined : patch.institution?.trim() || null;
  const currency = patch.currency === undefined ? undefined : patch.currency || null;

  if (currency !== undefined && currency !== cur.currency) {
    const [used] = await sql<{ n: number }[]>`select count(*)::int as n from wm_postings where account_id = ${id}`;
    if (used?.n) throw new LedgerError('invalid_input', 'tài khoản đã có bút toán: không đổi loại tiền được');
  }
  if (patch.hidden === true) {
    if (cur.isPlaceholder) throw new LedgerError('invalid_input', 'không ẩn tài khoản cha; ẩn từng tài khoản con');
    const held = await sql<{ commodity: string; total: string }[]>`
      select p.commodity, sum(p.amount)::text as total
      from wm_postings p join wm_transactions t on t.id = p.transaction_id
      where p.account_id = ${id} and t.status = 'posted'
      group by p.commodity having sum(p.amount) <> 0`;
    if (held.length > 0) {
      throw new LedgerError('invalid_input', 'tài khoản còn số dư: chuyển hết tiền đi rồi mới ẩn');
    }
  }

  try {
    await sql`
      update wm_accounts set
        name = coalesce(${name ?? null}, name),
        institution = ${institution === undefined ? sql`institution` : institution},
        currency = ${currency === undefined ? sql`currency` : currency},
        hidden = coalesce(${patch.hidden ?? null}::boolean, hidden),
        credit_limit = ${patch.creditLimit === undefined ? sql`credit_limit` : (patch.creditLimit?.toFixed() ?? null)}
      where id = ${id}`;
  } catch (e) {
    if (typeof e === 'object' && e && 'code' in e && (e as { code: string }).code === '23505') {
      throw new LedgerError('invalid_input', `đã có tài khoản "${name ?? ''}" ở đây`, { cause: e });
    }
    return translateDbError(e);
  }
  const acc = (await listAccounts(sql, { bookId: cur.bookId })).find((a) => a.id === id);
  if (!acc) throw new Error('account vanished after update');
  return acc;
}

/**
 * Number of live postings (any status) per account that has at least one. A posting is not live
 * when its transaction has been reversed, or is itself a reversal: the pair cancels out, so an
 * account whose only entry was reversed counts as empty again (and can take a new opening balance).
 */
export async function livePostingCounts(sql: Tx): Promise<Map<number, number>> {
  const rows = await sql<{ accountId: number; n: number }[]>`
    select p.account_id as "accountId", count(*)::int as n
    from wm_postings p
    join wm_transactions t on t.id = p.transaction_id
    where t.reverses_id is null
      and not exists (select 1 from wm_transactions r where r.reverses_id = t.id)
    group by p.account_id`;
  return new Map(rows.map((r) => [r.accountId, r.n]));
}
