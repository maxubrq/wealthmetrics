/**
 * What the Investments screen shows (Investments.dc.html), read only: positions at the latest
 * price, their remaining cost, unrealised gain (not income), realised gain this year (income),
 * the split by kind, bonds with accrued interest, recent sales and the state of each price source.
 */
import type { Tx } from '@/src/db/client';
import { accountByPath } from './accounts';
import { bondAccruedToDate, bondTerms, couponAmount, couponPeriods, holdingOf, quantityAt } from './bonds';
import { REALISED_ACCOUNT, lotsOf } from './investments';
import { Decimal, dec } from './money';
import { lastPriceFetches } from './prices';
import type { IsoDate } from './types';
import { PriceBook, daysBetween, type CommodityInfo, type Quote } from './valuation';

export interface Position {
  accountId: number;
  accountName: string;
  commodity: string;
  name: string;
  kind: CommodityInfo['kind'];
  quantity: Decimal;
  /** Remaining cost and its currency; average = cost / quantity. */
  cost: Decimal;
  costCommodity: string | null;
  avgCost: Decimal | null;
  price: Quote | null;
  /** In the display currency. */
  value: Decimal | null;
  costShown: Decimal | null;
  unrealised: Decimal | null;
}

export interface BondRow {
  accountId: number;
  code: string;
  name: string;
  issuer: string | null;
  faceValue: Decimal;
  quantity: Decimal;
  couponRate: Decimal;
  couponFreq: number;
  maturesOn: IsoDate;
  accrued: Decimal;
  nextCoupon: { on: IsoDate; amount: Decimal } | null;
  currency: string;
}

export interface Sale {
  transactionId: number;
  occurredOn: IsoDate;
  commodity: string;
  quantity: Decimal;
  realised: Decimal;
  currency: string;
}

export interface Portfolio {
  asOf: IsoDate;
  display: string;
  positions: Position[];
  value: Decimal;
  cost: Decimal;
  unrealised: Decimal;
  realisedThisYear: Decimal;
  /** Bond interest accrued and not yet paid, in the display currency (part of value). */
  accruedInterest: Decimal;
  byKind: { kind: CommodityInfo['kind']; value: Decimal }[];
  bonds: BondRow[];
  sales: Sale[];
  /** Commodities that could not be valued (no price, no trade, no cost). */
  unpriced: string[];
}

export async function portfolio(sql: Tx, opts: { asOf: IsoDate; display: string; prices?: PriceBook }): Promise<Portfolio> {
  const book = opts.prices ?? (await PriceBook.load(sql, opts.asOf));
  const conv = (amount: Decimal, from: string) => {
    const f = book.fx(from, opts.display, opts.asOf);
    return f ? amount.times(f.factor) : null;
  };

  const held = await sql<{ accountId: number; accountName: string; commodity: string; quantity: string }[]>`
    select p.account_id as "accountId", a.name as "accountName", p.commodity, sum(p.amount)::text as quantity
    from wm_postings p join wm_transactions t on t.id = p.transaction_id
    join wm_accounts a on a.id = p.account_id and a.type = 'asset'
    join wm_commodities c on c.code = p.commodity and c.kind <> 'fiat'
    where t.status = 'posted' and t.occurred_on <= ${opts.asOf}
    group by 1, 2, 3 having sum(p.amount) <> 0
    order by 3, 2`;

  const positions: Position[] = [];
  const unpriced: string[] = [];
  for (const h of held) {
    const info = book.info(h.commodity);
    const quantity = dec(h.quantity);
    const lots = await lotsOf(sql, h.accountId, h.commodity, opts.asOf);
    const cost = lots.reduce((t, l) => t.plus(l.remainingCost), new Decimal(0));
    const costCommodity = lots[0]?.costCommodity ?? null;
    const u = book.unit(h.commodity, opts.display, opts.asOf);
    if (!u) unpriced.push(h.commodity);
    const value = u ? quantity.times(u.value) : null;
    const costShown = costCommodity ? conv(cost, costCommodity) : null;
    positions.push({
      accountId: h.accountId,
      accountName: h.accountName,
      commodity: h.commodity,
      name: info?.name ?? h.commodity,
      kind: info?.kind ?? 'other',
      quantity,
      cost,
      costCommodity,
      avgCost: quantity.isZero() ? null : cost.div(quantity),
      price: u?.price ?? null,
      value,
      costShown,
      unrealised: value && costShown ? value.minus(costShown) : null,
    });
  }

  const bonds: BondRow[] = [];
  let accruedInterest = new Decimal(0);
  for (const p of positions.filter((x) => x.kind === 'bond')) {
    const b = await bondTerms(sql, p.commodity);
    const accrued = await bondAccruedToDate(sql, p.accountId, p.commodity, opts.asOf);
    accruedInterest = accruedInterest.plus(conv(accrued, b.quote) ?? 0);
    const next = couponPeriods(b).find((x) => x.end > opts.asOf);
    const h = await holdingOf(sql, p.accountId, p.commodity);
    bonds.push({
      accountId: p.accountId,
      code: b.code,
      name: b.name,
      issuer: b.issuer,
      faceValue: b.faceValue,
      quantity: p.quantity,
      couponRate: b.couponRate,
      couponFreq: b.couponFreq,
      maturesOn: b.maturesOn,
      accrued,
      nextCoupon: next ? { on: next.end, amount: couponAmount(b, next, quantityAt(h, opts.asOf)) } : null,
      currency: b.quote,
    });
  }

  const year = opts.asOf.slice(0, 4);
  const realisedId = (await accountByPath(sql, 'personal', REALISED_ACCOUNT)).id;
  const realised = await sql<{ commodity: string; amount: string }[]>`
    select p.commodity, (-sum(p.amount))::text as amount
    from wm_postings p join wm_transactions t on t.id = p.transaction_id
    where t.status = 'posted' and p.account_id = ${realisedId}
      and t.occurred_on >= ${`${year}-01-01`} and t.occurred_on <= ${opts.asOf}
    group by 1`;
  const realisedThisYear = realised.reduce((t, r) => t.plus(conv(dec(r.amount), r.commodity) ?? 0), new Decimal(0));

  const sales = (
    await sql<{ transactionId: number; occurredOn: string; commodity: string; quantity: string; realised: string | null; currency: string }[]>`
      select t.id as "transactionId", t.occurred_on::text as "occurredOn", l.commodity, sum(d.quantity)::text as quantity,
             (select (-sum(p.amount))::text from wm_postings p where p.transaction_id = t.id and p.account_id = ${realisedId}) as realised,
             l.cost_commodity as currency
      from wm_lot_disposals d join wm_lots l on l.id = d.lot_id join wm_transactions t on t.id = d.transaction_id
      where t.status = 'posted' and t.occurred_on <= ${opts.asOf}
        and not exists (select 1 from wm_transactions r where r.reverses_id = t.id and r.status = 'posted')
      group by t.id, t.occurred_on, l.commodity, l.cost_commodity
      order by t.occurred_on desc, t.id desc limit 3`
  ).map((r) => ({ ...r, quantity: dec(r.quantity), realised: dec(r.realised ?? '0') }));

  const value = positions.reduce((t, p) => t.plus(p.value ?? 0), new Decimal(0)).plus(accruedInterest);
  const cost = positions.reduce((t, p) => t.plus(p.costShown ?? 0), new Decimal(0));
  const byKindMap = new Map<CommodityInfo['kind'], Decimal>();
  for (const p of positions) byKindMap.set(p.kind, (byKindMap.get(p.kind) ?? new Decimal(0)).plus(p.value ?? 0));
  return {
    asOf: opts.asOf,
    display: opts.display,
    positions,
    value,
    cost,
    unrealised: positions.reduce((t, p) => t.plus(p.unrealised ?? 0), new Decimal(0)),
    realisedThisYear,
    accruedInterest,
    byKind: [...byKindMap].map(([kind, v]) => ({ kind, value: v })).sort((a, b) => b.value.comparedTo(a.value)),
    bonds,
    sales,
    unpriced,
  };
}

export interface SourceStatus {
  group: string;
  label: string;
  /** Date of the newest automatic price of the group. */
  latest: IsoDate | null;
  lastError: { at: Date; error: string | null } | null;
  ageDays: number | null;
}

const GROUP_LABEL: Record<string, string> = {
  fx: 'Tỷ giá',
  'vn-stock': 'Chứng khoán VN',
  'intl-stock': 'Chứng khoán quốc tế',
  fund: 'Quỹ mở',
  gold: 'Vàng',
  crypto: 'Crypto',
};

/** Per price group in use: newest price date and the latest failure if it came after the latest success. */
export async function priceSources(sql: Tx, asOf: IsoDate): Promise<SourceStatus[]> {
  const groups = await sql<{ group: string; latest: string | null }[]>`
    select coalesce(c.price_provider, 'fx') as group, max(p.on_date)::text as latest
    from wm_commodities c left join wm_prices p on p.commodity = c.code and p.source = 'provider' and p.on_date <= ${asOf}
    where (c.price_provider is not null) or (c.kind = 'fiat' and c.code <> 'VND')
    group by 1 order by 1`;
  const fetches = await lastPriceFetches(sql);
  const members = await sql<{ code: string; group: string }[]>`
    select code, coalesce(price_provider, 'fx') as group from wm_commodities where price_provider is not null or kind = 'fiat'`;
  return groups.map((g) => {
    const codes = new Set(members.filter((m) => m.group === g.group).map((m) => m.code));
    const mine = fetches.filter((f) => (g.group === 'fx' ? f.commodity === null : f.commodity !== null && codes.has(f.commodity)));
    const ok = mine.filter((f) => f.ok).reduce<Date | null>((t, f) => (!t || f.at > t ? f.at : t), null);
    const bad = mine.filter((f) => !f.ok).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    return {
      group: g.group,
      label: GROUP_LABEL[g.group] ?? g.group,
      latest: g.latest,
      lastError: bad && (!ok || bad.at > ok) ? { at: bad.at, error: bad.error } : null,
      ageDays: g.latest ? daysBetween(g.latest, asOf) : null,
    };
  });
}
