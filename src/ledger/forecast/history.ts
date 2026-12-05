/**
 * Monthly income and expense history for the forecast (SPEC "Dự báo 31/12").
 * `complete` drops the income and expense that will not repeat or is already modelled elsewhere
 * (interest, realised gains, provisions, withdrawals from the business, recurring/schedule entries);
 * `raw` keeps everything for the range; `current` is today's month so far.
 */
import type { Tx } from '@/src/db/client';
import { addMonths } from '../accrual';
import { listAccounts } from '../accounts';
import { Decimal, dec } from '../money';
import type { IsoDate } from '../types';
import type { PriceBook } from '../valuation';
import type { MonthFlow } from './model';

export const EXCLUDED_INCOME: readonly string[] = [
  'Thu nhập:Lãi tiền gửi',
  'Thu nhập:Lãi trái phiếu',
  'Thu nhập:Lãi cho vay',
  'Thu nhập:Rút từ Kinh doanh',
  'Thu nhập:Lãi/lỗ đầu tư đã thực hiện',
  'Thu nhập:Lãi/lỗ tỷ giá đã thực hiện',
  'Thu nhập:Hoàn nhập dự phòng',
];

export const EXCLUDED_EXPENSE: readonly string[] = [
  'Chi phí:Dự phòng nợ khó đòi',
  'Chi phí:Phí và thuế đầu tư:Phí và thuế tiền gửi',
];

export interface History {
  firstMonth: IsoDate | null;
  complete: MonthFlow[];
  raw: MonthFlow[];
  current: MonthFlow;
  missingRates: string[];
}

const monthStart = (d: IsoDate): IsoDate => `${d.slice(0, 7)}-01`;
const excludedPath = (path: string) =>
  [...EXCLUDED_INCOME, ...EXCLUDED_EXPENSE].some((p) => path === p || path.startsWith(`${p}:`));

const flow = (month: IsoDate, income: Decimal, expense: Decimal): MonthFlow => ({ month, income, expense, net: income.plus(expense) });

export async function monthlyHistory(
  sql: Tx,
  opts: { today: IsoDate; display: string; prices: PriceBook; maxMonths?: number },
): Promise<History> {
  const maxMonths = opts.maxMonths ?? 6;
  const thisMonth = monthStart(opts.today);
  const [first] = await sql<{ on: string | null }[]>`
    select to_char(coalesce(
             (select min(occurred_on) from wm_transactions where status = 'posted' and source = 'opening' and idempotency_key like 'opening:%'),
             (select min(occurred_on) from wm_transactions where status = 'posted')), 'YYYY-MM-DD') as "on"`;
  const earliest = first?.on as IsoDate | null | undefined;
  const firstMonth: IsoDate | null = earliest ? (earliest.endsWith('-01') ? earliest : addMonths(monthStart(earliest), 1)) : null;

  const months: IsoDate[] = [];
  if (firstMonth) {
    for (let m = firstMonth; m < thisMonth; m = addMonths(m, 1)) months.push(m);
  }
  const complete = months.slice(-maxMonths);
  const windowStart = complete[0] ?? thisMonth;

  const accounts = new Map((await listAccounts(sql)).map((a) => [a.id, a]));
  const rows = await sql<{ month: IsoDate; accountId: number; commodity: string; auto: boolean; amount: string }[]>`
    select to_char(t.occurred_on, 'YYYY-MM-01') as month, p.account_id as "accountId", p.commodity,
           (exists (select 1 from wm_proposals q where q.transaction_id = t.id and q.kind in ('recurring', 'schedule'))
            -- statement line approved first: the recurring proposal is 'merged' into it and holds no transaction of its own
            or exists (select 1 from wm_proposals s join wm_proposals r on r.merged_into = s.id and r.kind in ('recurring', 'schedule')
                       where s.transaction_id = t.id)) as auto,
           sum(p.amount)::text as amount
    from wm_postings p
    join wm_transactions t on t.id = p.transaction_id
    join wm_accounts a on a.id = p.account_id
    where t.status = 'posted' and a.type in ('income', 'expense')
      and t.occurred_on >= ${windowStart} and t.occurred_on <= ${opts.today}
    group by 1, 2, 3, 4`;

  const missing = new Set<string>();
  const rate = new Map<string, Decimal | null>();
  const value = (commodity: string): Decimal | null => {
    if (!rate.has(commodity)) rate.set(commodity, opts.prices.unit(commodity, opts.display, opts.today)?.value ?? null);
    return rate.get(commodity) ?? null;
  };

  const zero = () => new Decimal(0);
  const raw = new Map<IsoDate, { income: Decimal; expense: Decimal }>();
  const kept = new Map<IsoDate, { income: Decimal; expense: Decimal }>();
  const bucket = (m: Map<IsoDate, { income: Decimal; expense: Decimal }>, k: IsoDate) => {
    let b = m.get(k);
    if (!b) m.set(k, (b = { income: zero(), expense: zero() }));
    return b;
  };
  for (const r of rows) {
    const acc = accounts.get(r.accountId);
    if (!acc) continue;
    const v = value(r.commodity);
    if (!v) {
      missing.add(r.commodity);
      continue;
    }
    // Income is a credit (negative) and expense a debit (positive): negating gives income > 0, expense < 0.
    const signed = dec(r.amount).times(v).neg();
    const side = acc.type === 'income' ? 'income' : 'expense';
    const targets = [bucket(raw, r.month)];
    if (!r.auto && !excludedPath(acc.path)) targets.push(bucket(kept, r.month));
    for (const t of targets) t[side] = t[side].plus(signed);
  }

  const toFlow = (m: Map<IsoDate, { income: Decimal; expense: Decimal }>, month: IsoDate) => {
    const b = m.get(month);
    return flow(month, b?.income ?? zero(), b?.expense ?? zero());
  };
  const rawMonths = complete.map((m) => toFlow(raw, m));
  return {
    firstMonth,
    complete: complete.map((m) => toFlow(kept, m)),
    raw: rawMonths,
    current: toFlow(raw, thisMonth),
    missingRates: [...missing].sort(),
  };
}
