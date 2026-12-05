import type { Sql, Tx } from '@/src/db/client';
import { OPENING_EQUITY } from '@/src/db/seed-tree';
import { createAccount, listAccounts } from './accounts';
import { LedgerError } from './errors';
import type { Decimal } from './money';
import { inTransaction, insertTransaction, type RecordResult } from './transactions';
import type { Account, AccountSubtype, IsoDate } from './types';

/**
 * Starting balance of an account, offset against "Vốn chủ:Số dư đầu kỳ" of the same book.
 * One live opening entry per (account, commodity): to change it, reverse the old one first.
 * Liabilities are entered with their ledger sign (a 18.500.000 card debt is −18.500.000).
 */
export async function setOpeningBalance(sql: Sql, input: OpeningInput): Promise<RecordResult> {
  return inTransaction(sql, (tx) => openingEntry(tx, input));
}

interface OpeningInput {
  accountId: number;
  amount: Decimal;
  commodity?: string;
  asOf: IsoDate;
  idempotencyKey?: string;
}

async function openingEntry(tx: Tx, input: OpeningInput): Promise<RecordResult> {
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
}

/** Groups whose leaves only their own forms create: a hand-made leaf would lack terms, rate or schedule. */
export const MANAGED_PARENTS: Record<string, string> = {
  'Tài sản:Tiền gửi có kỳ hạn': 'dùng "Sổ tiết kiệm có kỳ hạn" hoặc "Khoản gửi rút linh hoạt"',
  'Tài sản:Phải thu lãi': 'tài khoản này tạo tự động cùng sổ tiết kiệm hoặc trái phiếu',
  'Tài sản:Cho vay': 'dùng "Khoản cho vay"',
};

export interface OpenAccountInput {
  parentId: number;
  name: string;
  subtype?: AccountSubtype;
  currency: string | null;
  institution?: string | null;
  /** Credit cards only. */
  creditLimit?: Decimal | null;
  /** Hand-valued assets: yearly loss of value, counted from `asOf` (SPEC "Mất giá ước tính"). */
  depreciationRate?: Decimal | null;
  /** What the account holds (asset) or owes (liability) today, as a positive number. Empty or 0: no entry. */
  balance?: Decimal;
  asOf: IsoDate;
}

/**
 * Add an account from the "+ Thêm" forms (SPEC "Thêm theo nhu cầu"): the leaf and its current balance
 * as an opening entry, in one transaction. Refuses the groups in MANAGED_PARENTS.
 */
export async function openAccount(sql: Sql, input: OpenAccountInput): Promise<{ account: Account; openingId: number | null }> {
  return inTransaction(sql, async (tx) => {
    const parent = (await listAccounts(tx)).find((a) => a.id === input.parentId);
    if (!parent) throw new LedgerError('not_found', `không có nhóm ${input.parentId}`);
    const managed = Object.entries(MANAGED_PARENTS).find(([path]) => parent.path === path || parent.path.startsWith(`${path}:`));
    if (managed) throw new LedgerError('invalid_input', `không thêm tài khoản thường dưới ${managed[0].replace(/:/g, ' · ')}: ${managed[1]}`);
    const account = await createAccount(tx, {
      parentId: input.parentId,
      name: input.name,
      ...(input.subtype ? { subtype: input.subtype } : {}),
      currency: input.currency,
      institution: input.institution ?? null,
      creditLimit: input.creditLimit ?? null,
      depreciation: input.depreciationRate ? { rate: input.depreciationRate, since: input.asOf } : null,
    });
    if (!input.balance || input.balance.isZero()) return { account, openingId: null };
    const amount = account.type === 'liability' ? input.balance.negated() : input.balance;
    const r = await openingEntry(tx, { accountId: account.id, amount, asOf: input.asOf });
    return { account, openingId: r.id };
  });
}
