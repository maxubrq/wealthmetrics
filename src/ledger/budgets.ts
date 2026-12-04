/**
 * Monthly budget of the personal book (SPEC "Ngân sách"): the ten budget categories are the ten
 * expense accounts under "Chi phí" (sub-accounts roll up into them). Spending is what was posted
 * to them; tax, loan principal and transfers never post to these accounts, so they are never
 * counted, while loan interest booked to a category is.
 */
import type { Sql, Tx } from '@/src/db/client';
import { BUDGET_CATEGORIES } from '@/src/db/seed-tree';
import { getBook, listAccounts } from './accounts';
import { LedgerError } from './errors';
import { dueDates } from './inbox/recurrence';
import { listRecurringRules } from './inbox/recurring';
import { Decimal, dec, toDb } from './money';
import { conversionFactor } from './prices';
import type { Account, IsoDate } from './types';

export const BUDGET_CURRENCY = 'VND';

export interface BudgetUpcoming {
  name: string;
  dueOn: IsoDate;
  amount: Decimal;
}

export interface BudgetRow {
  account: Account;
  limit: Decimal | null;
  spent: Decimal;
  /** spent / limit, null without a limit. */
  ratio: Decimal | null;
  upcoming: BudgetUpcoming[];
}

export interface BudgetReport {
  month: IsoDate;
  currency: string;
  rows: BudgetRow[];
  totalLimit: Decimal;
  totalSpent: Decimal;
  /** Share of the month elapsed at `today` (0 before it starts, 1 once it is over): the even-pace mark. */
  pace: Decimal;
  /** Commodities spent this month that have no rate to VND (left out of the totals). */
  missingRates: string[];
}

/** First day of the month containing `date`. */
export function monthStart(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

export function monthEnd(month: IsoDate): IsoDate {
  const [y, m] = month.split('-').map((x) => parseInt(x, 10)) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month.slice(0, 7)}-${String(last).padStart(2, '0')}`;
}

/** The ten category accounts, in budget order. */
export async function budgetCategories(sql: Tx): Promise<Account[]> {
  const book = await getBook(sql, 'personal');
  const accounts = await listAccounts(sql, { bookId: book.id });
  return BUDGET_CATEGORIES.map((name) => accounts.find((a) => a.path === `Chi phí:${name}`)).filter(
    (a): a is Account => a !== undefined,
  );
}

export async function setBudget(sql: Sql, input: { accountId: number; month: IsoDate; amount: Decimal }): Promise<void> {
  const categories = await budgetCategories(sql);
  if (!categories.some((c) => c.id === input.accountId)) {
    throw new LedgerError('invalid_input', 'ngân sách chỉ đặt cho 10 hạng mục chi của sổ Cá nhân');
  }
  if (input.amount.isNegative()) throw new LedgerError('invalid_input', 'hạn mức không âm');
  await sql`
    insert into wm_budgets (account_id, month, amount, currency)
    values (${input.accountId}, ${monthStart(input.month)}, ${toDb(input.amount)}, ${BUDGET_CURRENCY})
    on conflict (account_id, month) do update set amount = excluded.amount`;
}

export async function budgetReport(sql: Tx, opts: { month: IsoDate; today: IsoDate }): Promise<BudgetReport> {
  const start = monthStart(opts.month);
  const end = monthEnd(start);
  const asOf = opts.today < end ? opts.today : end;
  const categories = await budgetCategories(sql);
  const all = await listAccounts(sql, { bookId: categories[0]?.bookId ?? -1 });
  const categoryOf = new Map<number, number>();
  for (const a of all) {
    const c = categories.find((c) => a.path === c.path || a.path.startsWith(`${c.path}:`));
    if (c) categoryOf.set(a.id, c.id);
  }

  const ids = [...categoryOf.keys()];
  const spentRows =
    ids.length === 0
      ? []
      : await sql<{ accountId: number; commodity: string; total: string }[]>`
          select p.account_id as "accountId", p.commodity, sum(p.amount)::text as total
          from wm_postings p join wm_transactions t on t.id = p.transaction_id
          where t.status = 'posted' and t.occurred_on between ${start} and ${end} and p.account_id in ${sql(ids)}
          group by p.account_id, p.commodity`;
  const limits = await sql<{ accountId: number; amount: string }[]>`
    select account_id as "accountId", amount::text as amount from wm_budgets where month = ${start}`;

  const missing = new Set<string>();
  const factors = new Map<string, Decimal | null>();
  const toVnd = async (amount: Decimal, commodity: string): Promise<Decimal | null> => {
    if (commodity === BUDGET_CURRENCY) return amount;
    if (!factors.has(commodity)) factors.set(commodity, (await conversionFactor(sql, commodity, BUDGET_CURRENCY, asOf))?.factor ?? null);
    const f = factors.get(commodity);
    if (!f) {
      missing.add(commodity);
      return null;
    }
    return amount.times(f).toDecimalPlaces(0);
  };

  const spent = new Map<number, Decimal>();
  for (const r of spentRows) {
    const v = await toVnd(dec(r.total), r.commodity);
    const c = categoryOf.get(r.accountId);
    if (v && c !== undefined) spent.set(c, (spent.get(c) ?? new Decimal(0)).plus(v));
  }

  const upcoming = new Map<number, BudgetUpcoming[]>();
  const tomorrow = new Date(Date.parse(`${opts.today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  for (const rule of await listRecurringRules(sql)) {
    const c = categoryOf.get(rule.counterAccountId);
    if (!rule.enabled || c === undefined) continue;
    for (const due of dueDates(rule, tomorrow > start ? tomorrow : start, end)) {
      const v = await toVnd(dec(rule.amount).neg(), rule.commodity);
      if (v) upcoming.set(c, [...(upcoming.get(c) ?? []), { name: rule.name, dueOn: due, amount: v }]);
    }
  }

  const rows: BudgetRow[] = categories.map((account) => {
    const l = limits.find((x) => x.accountId === account.id);
    const limit = l ? dec(l.amount) : null;
    const s = spent.get(account.id) ?? new Decimal(0);
    return {
      account,
      limit,
      spent: s,
      ratio: limit && !limit.isZero() ? s.div(limit) : null,
      upcoming: (upcoming.get(account.id) ?? []).sort((a, b) => a.dueOn.localeCompare(b.dueOn)),
    };
  });

  const days = parseInt(end.slice(8), 10);
  const elapsed = opts.today < start ? 0 : opts.today > end ? days : parseInt(opts.today.slice(8), 10);
  return {
    month: start,
    currency: BUDGET_CURRENCY,
    rows,
    totalLimit: rows.reduce((t, r) => t.plus(r.limit ?? 0), new Decimal(0)),
    totalSpent: rows.reduce((t, r) => t.plus(r.spent), new Decimal(0)),
    pace: new Decimal(elapsed).div(days),
    missingRates: [...missing],
  };
}
