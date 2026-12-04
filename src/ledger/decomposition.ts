/**
 * Change in net worth between two days, split into savings, price and FX (SPEC "Tách thay đổi tài
 * sản ròng"). The three parts add up to NW(to) − NW(from), each side rounded as displayed.
 *
 * (from, to] is cut at every day with a posting to an asset or liability account. Across each cut
 * [a, b] holdings q are constant: price += q·(p_b − p_a)·X_a, FX += q·p_b·(X_b − X_a). The entries
 * of day b are valued at day b's prices; since each entry balances per commodity, what it adds to
 * net worth equals −Σ of its income, expense and equity lines, classified by account.
 */
import type { Tx } from '@/src/db/client';
import { LedgerError } from './errors';
import { Decimal, dec } from './money';
import type { IsoDate } from './types';
import { PriceBook, type UnitValue } from './valuation';

export type Part = 'savings' | 'price' | 'fx';

/** Equity accounts that are not savings; every income and expense account, and other equity, is. */
const EQUITY_PART: Record<string, Part> = {
  'Đánh giá lại tài sản': 'price',
  'Trung gian mua bán tài sản': 'price',
  'Chuyển đổi tiền tệ': 'fx',
};

export interface Decomposition {
  from: IsoDate;
  to: IsoDate;
  display: string;
  start: Decimal;
  end: Decimal;
  change: Decimal;
  savings: Decimal;
  price: Decimal;
  fx: Decimal;
  /** Unrounded parts, for tests and drill-down. */
  exact: { savings: Decimal; price: Decimal; fx: Decimal };
}

export interface Delta {
  on: IsoDate;
  commodity: string;
  /** 'hold' for asset and liability lines; otherwise the part the line counts towards. */
  kind: 'hold' | Part;
  amount: Decimal;
}

export async function decompose(sql: Tx, opts: { from: IsoDate; to: IsoDate; display: string; prices?: PriceBook }): Promise<Decomposition> {
  if (opts.to < opts.from) throw new LedgerError('invalid_input', 'ngày cuối trước ngày đầu');
  const [disp] = await sql<{ decimals: number }[]>`select decimals from wm_commodities where code = ${opts.display} and kind = 'fiat'`;
  if (!disp) throw new LedgerError('invalid_input', `${opts.display} không phải tiền tệ`);
  const book = opts.prices ?? (await PriceBook.load(sql, opts.to));

  const opening = await sql<{ commodity: string; amount: string }[]>`
    select p.commodity, sum(p.amount)::text as amount
    from wm_postings p join wm_transactions t on t.id = p.transaction_id join wm_accounts a on a.id = p.account_id
    where t.status = 'posted' and a.type in ('asset', 'liability') and t.occurred_on <= ${opts.from}
    group by p.commodity`;
  const rows = await sql<{ on: string; commodity: string; type: string; name: string; amount: string }[]>`
    select t.occurred_on::text as on, p.commodity, a.type, a.name, sum(p.amount)::text as amount
    from wm_postings p join wm_transactions t on t.id = p.transaction_id join wm_accounts a on a.id = p.account_id
    where t.status = 'posted' and t.occurred_on > ${opts.from} and t.occurred_on <= ${opts.to}
    group by 1, 2, 3, 4 order by 1`;
  const deltas: Delta[] = rows.map((r) => ({
    on: r.on,
    commodity: r.commodity,
    kind: r.type === 'asset' || r.type === 'liability' ? 'hold' : r.type === 'equity' ? (EQUITY_PART[r.name] ?? 'savings') : 'savings',
    amount: dec(r.amount),
  }));

  const opened = opening.map((r) => ({ commodity: r.commodity, amount: dec(r.amount) }));
  const { start, end, parts } = splitChange(book, opts.display, opts.from, opts.to, opened, deltas);
  const dp = disp.decimals;
  const change = end.toDecimalPlaces(dp).minus(start.toDecimalPlaces(dp));
  const savings = parts.savings.toDecimalPlaces(dp);
  const fx = parts.fx.toDecimalPlaces(dp);
  return {
    from: opts.from,
    to: opts.to,
    display: opts.display,
    start,
    end,
    change,
    savings,
    fx,
    price: change.minus(savings).minus(fx),
    exact: parts,
  };
}

/**
 * The arithmetic, pure: opening holdings at the end of `from`, then the day-by-day lines in
 * (from, to]. Returns NW(from), NW(to) and the unrounded parts (their sum is NW(to) − NW(from)).
 */
export function splitChange(
  book: PriceBook,
  display: string,
  from: IsoDate,
  to: IsoDate,
  opening: { commodity: string; amount: Decimal }[],
  deltas: Delta[],
): { start: Decimal; end: Decimal; parts: Record<Part, Decimal> } {
  const unit = (c: string, on: IsoDate): UnitValue => {
    const u = book.unit(c, display, on);
    if (!u) {
      const what = book.isFiat(c) ? `tỷ giá ${c}/${display}` : `giá ${c}`;
      throw new LedgerError('missing_rate', `chưa có ${what} đến ngày ${on}`);
    }
    return u;
  };
  const value = (q: Map<string, Decimal>, on: IsoDate) =>
    [...q].reduce((t, [c, n]) => (n.isZero() ? t : t.plus(n.times(unit(c, on).value))), new Decimal(0));

  const held = new Map<string, Decimal>(opening.map((r) => [r.commodity, r.amount]));
  const start = value(held, from);
  const parts: Record<Part, Decimal> = { savings: new Decimal(0), price: new Decimal(0), fx: new Decimal(0) };

  const days = [...new Set(deltas.filter((x) => x.kind === 'hold').map((x) => x.on))];
  if (days.at(-1) !== to) days.push(to);
  let a = from;
  for (const b of days) {
    if (b !== a) {
      for (const [c, q] of held) {
        if (q.isZero()) continue;
        const ua = unit(c, a);
        const ub = unit(c, b);
        parts.price = parts.price.plus(q.times(ub.p.minus(ua.p)).times(ua.x));
        parts.fx = parts.fx.plus(q.times(ub.p).times(ub.x.minus(ua.x)));
      }
    }
    for (const x of deltas) {
      if (x.on !== b) continue;
      if (x.kind === 'hold') {
        held.set(x.commodity, (held.get(x.commodity) ?? new Decimal(0)).plus(x.amount));
      } else {
        parts[x.kind] = parts[x.kind].minus(x.amount.times(unit(x.commodity, b).value));
      }
    }
    a = b;
  }
  const end = value(held, to);

  return { start, end, parts };
}
