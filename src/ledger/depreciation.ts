/**
 * Estimated loss of value of hand-valued assets (SPEC "Mất giá ước tính"): each month end books a
 * revaluation entry taking `balance × (1 − (1 − r)^(days/365))` off the asset, against
 * "Vốn chủ:Đánh giá lại tài sản". Days run from the previous month end, or from the day the rate
 * was set if later; nothing is back-filled before that day.
 */
import { Decimal } from './money';
import { accountByPath } from './accounts';
import { addDays, days, monthEnds } from './accrual';
import { REVALUATION_ACCOUNT } from './investments';
import { insertTransaction } from './transactions';
import type { Sql, Tx } from '@/src/db/client';
import type { IsoDate } from './types';

interface Row {
  id: number;
  bookId: number;
  name: string;
  currency: string;
  rate: string;
  since: string;
  decimals: number;
}

async function balanceAt(tx: Tx, accountId: number, on: IsoDate, onlyRevaluation = false): Promise<Decimal> {
  const [b] = await tx<{ total: string }[]>`
    select coalesce(sum(p.amount), 0)::text as total
    from wm_postings p join wm_transactions t on t.id = p.transaction_id
    where t.status = 'posted' and p.account_id = ${accountId} and t.occurred_on <= ${on}
      ${onlyRevaluation ? tx`and t.source = 'revaluation'` : tx``}`;
  return new Decimal(b?.total ?? '0');
}

/** Book every month end up to `upTo` that has not been booked yet. Returns how many entries were created. */
export async function depreciateAssets(tx: Tx, upTo: IsoDate): Promise<number> {
  const assets = await tx<Row[]>`
    select a.id, a.book_id as "bookId", a.name, a.currency, a.depreciation_rate::text as rate,
           a.depreciation_since::text as since, c.decimals
    from wm_accounts a join wm_commodities c on c.code = a.currency
    where a.depreciation_rate is not null and a.removed_at is null and not a.hidden and not a.is_placeholder
    order by a.id`;
  if (assets.length === 0) return 0;
  const reval = (await accountByPath(tx, 'personal', REVALUATION_ACCOUNT)).id;
  let n = 0;
  for (const a of assets) {
    const keep = new Decimal(1).minus(a.rate);
    for (const end of monthEnds(a.since, upTo)) {
      const prevEnd = addDays(`${end.slice(0, 8)}01`, -1);
      const span = days(a.since > prevEnd ? a.since : prevEnd, end);
      if (span <= 0) continue;
      const value = await balanceAt(tx, a.id, end);
      if (value.lte(0)) continue;
      const loss = value.times(new Decimal(1).minus(keep.pow(new Decimal(span).div(365)))).toDecimalPlaces(a.decimals, Decimal.ROUND_HALF_UP);
      if (loss.isZero()) continue;
      const r = await insertTransaction(tx, {
        bookId: a.bookId,
        occurredOn: end,
        description: `Mất giá ước tính ${a.name} đến ${end}`,
        source: 'revaluation',
        idempotencyKey: `depreciation:${a.id}:${end}`,
        postings: [
          { accountId: a.id, amount: loss.neg(), commodity: a.currency },
          { accountId: reval, amount: loss, commodity: a.currency },
        ],
      });
      if (r.created) n++;
    }
  }
  return n;
}

/** A hand-valued asset split into what was put in and the estimated, unrealised gain or loss. */
export async function assetGain(sql: Sql | Tx, accountId: number, asOf: IsoDate): Promise<{ cost: Decimal; value: Decimal; gain: Decimal }> {
  const value = await balanceAt(sql, accountId, asOf);
  const gain = await balanceAt(sql, accountId, asOf, true);
  return { cost: value.minus(gain), value, gain };
}
