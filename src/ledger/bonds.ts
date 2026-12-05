/**
 * Bonds (SPEC "Lãi dồn tích"): terms live on the commodity (face value, coupon, frequency, issue and
 * maturity dates, day count); holdings are lots in an investment account. Accrued interest is booked
 * per (account, bond) into a leaf under "Tài sản:Phải thu lãi".
 *
 * Cumulative accrual of a coupon period through day L, for a holder whose quantity changes:
 *   A(L) = round(face × rate × Σ quantity held on each day × that day's year fraction).
 * Interest paid to or received from the other side when buying or selling between coupon dates
 * sits in the same receivable (lines with source 'trade'). On the coupon date the receivable is
 * cleared by A(last month end) + those trade lines, and the rest of the coupon is income.
 */
import type { Sql, Tx } from '@/src/db/client';
import { accountByPath, createAccount } from './accounts';
import { accrualPoints, addDays, type DayCount, periods, type Period, yearFraction } from './accrual';
import { LedgerError } from './errors';
import { buyInTx, ensureInstrument, lockLots, lotsOf, type BuyInput, type NewInstrument, REALISED_ACCOUNT, TRADING_ACCOUNT, type TradeResult } from './investments';
import { insertScheduled } from './inbox/scheduled';
import { lockInbox, type ProposalLine } from './inbox/store';
import { Decimal, dec, toDb } from './money';
import { inTransaction, insertTransaction } from './transactions';
import type { IsoDate } from './types';

export const BOND_INCOME = 'Thu nhập:Lãi trái phiếu';

export interface BondTerms {
  code: string;
  name: string;
  quote: string;
  decimals: number;
  faceValue: Decimal;
  couponRate: Decimal;
  couponFreq: number;
  issuedOn: IsoDate;
  maturesOn: IsoDate;
  dayCount: DayCount;
  issuer: string | null;
}

export async function bondTerms(sql: Tx, code: string): Promise<BondTerms> {
  const [r] = await sql<{ code: string; name: string; quote: string; decimals: number; faceValue: string; couponRate: string; couponFreq: number; issuedOn: string; maturesOn: string; dayCount: DayCount | null; issuer: string | null }[]>`
    select b.code, b.name, b.quote, q.decimals, b.face_value::text as "faceValue", b.coupon_rate::text as "couponRate",
           b.coupon_freq as "couponFreq", b.issued_on::text as "issuedOn", b.matures_on::text as "maturesOn",
           b.day_count as "dayCount", b.issuer
    from wm_commodities b join wm_commodities q on q.code = b.quote
    where b.code = ${code} and b.kind = 'bond'`;
  if (!r) throw new LedgerError('not_found', `không có trái phiếu ${code}`);
  return { ...r, faceValue: dec(r.faceValue), couponRate: dec(r.couponRate), dayCount: r.dayCount ?? 'act365' };
}

export const couponPeriods = (b: Pick<BondTerms, 'issuedOn' | 'maturesOn' | 'couponFreq'>): Period[] =>
  periods(b.issuedOn, b.maturesOn, 12 / b.couponFreq);

/** One coupon period's interest on `quantity` bonds held throughout. */
export const couponAmount = (b: BondTerms, p: Period, quantity: Decimal): Decimal =>
  quantity.times(b.faceValue).times(b.couponRate).times(yearFraction(b.dayCount, p.start, p.end)).toDecimalPlaces(b.decimals);

/** Quantity held at the end of each day: changes (date, delta), oldest first. */
export type Holding = { on: IsoDate; delta: Decimal }[];

export async function holdingOf(sql: Tx, accountId: number, code: string): Promise<Holding> {
  const rows = await sql<{ on: string; delta: string }[]>`
    select t.occurred_on::text as "on", sum(p.amount)::text as delta
    from wm_postings p join wm_transactions t on t.id = p.transaction_id
    where t.status = 'posted' and p.account_id = ${accountId} and p.commodity = ${code}
    group by t.occurred_on order by t.occurred_on`;
  return rows.map((r) => ({ on: r.on, delta: dec(r.delta) }));
}

export const quantityAt = (h: Holding, endOfDay: IsoDate): Decimal =>
  h.filter((x) => x.on <= endOfDay).reduce((t, x) => t.plus(x.delta), new Decimal(0));

/** A(L): cumulative accrual of period p through the end of `through`, quantity-weighted. */
export function bondAccrued(b: BondTerms, p: Period, h: Holding, through: IsoDate): Decimal {
  const end = addDays(through, 1) < p.end ? addDays(through, 1) : p.end;
  if (end <= p.start) return new Decimal(0);
  // Segments of constant quantity inside [p.start, end).
  const cuts = [p.start, ...h.map((x) => addDays(x.on, 0)).filter((d) => d > p.start && d < end), end];
  let weighted = new Decimal(0);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i] as IsoDate;
    const z = cuts[i + 1] as IsoDate;
    if (z <= a) continue;
    const q = quantityAt(h, a);
    if (!q.isZero()) weighted = weighted.plus(q.times(yearFraction(b.dayCount, a, z)));
  }
  return b.faceValue.times(b.couponRate).times(weighted).toDecimalPlaces(b.decimals);
}

export interface NewBond {
  code: string;
  name: string;
  quote: string;
  bond: NonNullable<NewInstrument['bond']>;
  /** The first purchase. accrued: interest already accrued, paid to the seller when bought mid-period. */
  purchase: Omit<BuyInput, 'commodity' | 'accruedInterest'> & { accrued?: Decimal };
}

/**
 * Declare a bond (or a tradable certificate of deposit) and record its first purchase, in one
 * transaction (SPEC "Thêm theo nhu cầu"). A code that already exists is refused: buy more on the
 * investments screen instead, so terms are never silently ignored.
 */
export async function addBond(sql: Sql, input: NewBond): Promise<TradeResult & { lotId: number | null }> {
  return inTransaction(sql, async (tx) => {
    const code = input.code.trim().toUpperCase();
    if (input.purchase.key) {
      // A replayed form (double tap) returns the first purchase instead of "code exists".
      const [done] = await tx<{ id: number; lotId: number | null }[]>`
        select t.id, (select l.id from wm_lots l where l.transaction_id = t.id) as "lotId"
        from wm_transactions t where t.source = 'trade' and t.idempotency_key = ${input.purchase.key}`;
      if (done) return { transactionId: done.id, created: false, lotId: done.lotId };
    }
    const [exists] = await tx<{ code: string }[]>`select code from wm_commodities where code = ${code}`;
    if (exists) throw new LedgerError('invalid_input', `mã ${code} đã có: mua thêm ở màn Đầu tư`);
    await ensureInstrument(tx, { code, name: input.name, kind: 'bond', quote: input.quote, bond: input.bond });
    const { accrued, ...purchase } = input.purchase;
    const accruedInterest =
      accrued && !accrued.isZero() ? { amount: accrued, receivableAccountId: await bondReceivable(tx, purchase.accountId, code) } : undefined;
    return buyInTx(tx, { ...purchase, commodity: code, ...(accruedInterest ? { accruedInterest } : {}) });
  });
}

/** The receivable leaf for one bond in one account, created on first use. */
export async function bondReceivable(tx: Tx, accountId: number, code: string): Promise<number> {
  const [acc] = await tx<{ name: string; bookId: number }[]>`select name, book_id as "bookId" from wm_accounts where id = ${accountId}`;
  if (!acc) throw new LedgerError('not_found', `không có tài khoản ${accountId}`);
  const b = await bondTerms(tx, code);
  const parent = await accountByPath(tx, 'personal', 'Tài sản:Phải thu lãi');
  const name = `${code} · ${acc.name}`;
  const [existing] = await tx<{ id: number }[]>`select id from wm_accounts where parent_id = ${parent.id} and name = ${name}`;
  if (existing) return existing.id;
  return (await createAccount(tx, { parentId: parent.id, name, subtype: 'receivable', currency: b.quote })).id;
}

interface Position {
  accountId: number;
  accountName: string;
  bookId: number;
  code: string;
}

/** Every (account, bond) that ever held a bond. */
async function positions(tx: Tx): Promise<Position[]> {
  return tx<Position[]>`
    select distinct l.account_id as "accountId", a.name as "accountName", a.book_id as "bookId", l.commodity as code
    from wm_lots l join wm_commodities c on c.code = l.commodity and c.kind = 'bond'
    join wm_accounts a on a.id = l.account_id
    order by 1, 4`;
}

/** Interest lines with source 'trade' on the receivable in (start, through]. */
async function tradedInterest(tx: Tx, receivableId: number, p: Period, through: IsoDate): Promise<Decimal> {
  const [r] = await tx<{ total: string }[]>`
    select coalesce(sum(pp.amount), 0)::text as total from wm_postings pp join wm_transactions t on t.id = pp.transaction_id
    where t.status = 'posted' and t.source = 'trade' and pp.account_id = ${receivableId}
      and t.occurred_on >= ${p.start} and t.occurred_on <= ${through}
      and not exists (select 1 from wm_transactions rv where rv.reverses_id = t.id and rv.status = 'posted')`;
  return dec(r?.total ?? '0');
}

/** Book every missing month-end bond accrual through `upTo`. Idempotent. */
export async function accrueBonds(tx: Tx, upTo: IsoDate): Promise<number> {
  const income = (await accountByPath(tx, 'personal', BOND_INCOME)).id;
  let n = 0;
  for (const pos of await positions(tx)) {
    const b = await bondTerms(tx, pos.code);
    const h = await holdingOf(tx, pos.accountId, pos.code);
    if (h.length === 0) continue;
    let receivable: number | null = null;
    for (const p of couponPeriods(b)) {
      if (p.start > upTo) break;
      let prev = new Decimal(0);
      for (const l of accrualPoints(p, upTo)) {
        const cum = bondAccrued(b, p, h, l);
        const amount = cum.minus(prev);
        prev = cum;
        if (amount.isZero()) continue;
        receivable ??= await bondReceivable(tx, pos.accountId, pos.code);
        const r = await insertTransaction(tx, {
          bookId: pos.bookId,
          occurredOn: l,
          description: `Lãi dồn tích ${pos.code} đến ${l}`,
          source: 'accrual',
          idempotencyKey: `bond:${pos.accountId}:${pos.code}:${l}`,
          postings: [
            { accountId: receivable, amount, commodity: b.quote },
            { accountId: income, amount: amount.neg(), commodity: b.quote },
          ],
        });
        if (r.created) n++;
      }
    }
  }
  return n;
}

/** The cash account that paid for the latest purchase: where coupons and redemption go. */
async function payoutAccount(tx: Tx, accountId: number, code: string): Promise<number> {
  const [r] = await tx<{ id: number }[]>`
    select p.account_id as id from wm_lots l
    join wm_postings p on p.transaction_id = l.transaction_id
    join wm_accounts a on a.id = p.account_id and a.type = 'asset' and a.currency = l.cost_commodity and a.subtype <> 'receivable'
    where l.account_id = ${accountId} and l.commodity = ${code} and p.amount < 0
    order by l.acquired_on desc, l.id desc limit 1`;
  if (!r) throw new LedgerError('not_found', `không tìm được tài khoản nhận lãi của ${code}`);
  return r.id;
}

export const bondScheduleKey = (accountId: number, code: string, p: Period) =>
  `bond:${accountId}:${code}:${p.final ? 'maturity' : 'coupon'}:${p.end}`;

/** Lines of a coupon date (and the redemption at maturity) for one position. */
export async function bondScheduleLines(tx: Tx, pos: Position, b: BondTerms, p: Period): Promise<ProposalLine[]> {
  const h = await holdingOf(tx, pos.accountId, pos.code);
  const held = quantityAt(h, addDays(p.end, -1));
  if (held.lte(0)) return [];
  const receivable = await bondReceivable(tx, pos.accountId, pos.code);
  const income = (await accountByPath(tx, 'personal', BOND_INCOME)).id;
  const payout = await payoutAccount(tx, pos.accountId, pos.code);
  const coupon = couponAmount(b, p, held);
  const last = accrualPoints(p, p.end).at(-1);
  const clearing = (last ? bondAccrued(b, p, h, last) : new Decimal(0)).plus(await tradedInterest(tx, receivable, p, addDays(p.end, -1)));
  const lines: ProposalLine[] = [];
  const add = (accountId: number, amount: Decimal, commodity: string, role: ProposalLine['role'], memo: string) => {
    if (!amount.isZero()) lines.push({ accountId, amount: toDb(amount), commodity, role, memo });
  };
  if (!p.final) {
    add(payout, coupon, b.quote, 'event', 'coupon');
  } else {
    const lots = (await lotsOf(tx, pos.accountId, pos.code)).filter((l) => l.remaining.gt(0) || !l.remainingCost.isZero());
    const cost = lots.reduce((t, l) => t.plus(l.remainingCost), new Decimal(0));
    const redemption = held.times(b.faceValue).toDecimalPlaces(b.decimals);
    const trading = (await accountByPath(tx, 'personal', TRADING_ACCOUNT)).id;
    add(payout, redemption.plus(coupon), b.quote, 'event', 'gốc và coupon cuối');
    add(pos.accountId, held.neg(), pos.code, 'counter', 'đáo hạn');
    add(trading, held, pos.code, 'counter', 'đáo hạn');
    add(trading, cost.neg(), b.quote, 'counter', 'giá vốn');
    add((await accountByPath(tx, 'personal', REALISED_ACCOUNT)).id, redemption.minus(cost).neg(), b.quote, 'counter', 'lãi/lỗ khi đáo hạn');
  }
  add(receivable, clearing.neg(), b.quote, 'counter', 'lãi đã dồn tích');
  add(income, coupon.minus(clearing).neg(), b.quote, 'counter', 'lãi phần còn lại');
  return lines;
}

/** Put coupon dates and maturities due by `today + horizonDays` into the inbox, once each. */
export async function scheduleBonds(tx: Tx, today: IsoDate, horizonDays = 31): Promise<number> {
  await lockInbox(tx);
  const until = addDays(today, horizonDays);
  let n = 0;
  for (const pos of await positions(tx)) {
    const b = await bondTerms(tx, pos.code);
    for (const p of couponPeriods(b)) {
      if (p.end > until) break;
      if (p.end <= today && p.end < addDays(today, -366)) continue;
      const key = bondScheduleKey(pos.accountId, pos.code, p);
      const [exists] = await tx`select 1 from wm_proposals where schedule_key = ${key}`;
      if (exists) continue;
      const lines = await bondScheduleLines(tx, pos, b, p);
      if (lines.length < 2) continue;
      if (await insertScheduled(tx, {
        kind: 'schedule',
        bookId: pos.bookId,
        occurredOn: p.end,
        dueOn: p.end,
        description: `${p.final ? 'Đáo hạn' : 'Coupon'} ${pos.code} · ${pos.accountName}`,
        lines,
        scheduleKey: key,
      })) n++;
    }
  }
  return n;
}

/** After a bond's maturity is approved: the lots leave (disposals at their remaining cost). */
export async function afterBondApproved(tx: Tx, key: string, transactionId: number): Promise<void> {
  const m = /^bond:(\d+):([^:]+):maturity:/.exec(key);
  if (!m) return;
  await lockLots(tx);
  const accountId = parseInt(m[1] ?? '0', 10);
  for (const l of await lotsOf(tx, accountId, m[2] ?? '')) {
    if (l.remaining.lte(0) && l.remainingCost.isZero()) continue;
    if (l.remaining.lte(0)) throw new LedgerError('invalid_input', 'lô trái phiếu lệch giá vốn; tạo lại bản nháp đáo hạn');
    await tx`insert into wm_lot_disposals (lot_id, transaction_id, quantity, cost)
             values (${l.id}, ${transactionId}, ${toDb(l.remaining)}, ${toDb(l.remainingCost)})`;
  }
}

/** Interest earned in the current coupon period through `asOf`, booked or not, plus interest bought. */
export async function bondAccruedToDate(sql: Tx, accountId: number, code: string, asOf: IsoDate): Promise<Decimal> {
  const b = await bondTerms(sql, code);
  const p = couponPeriods(b).find((x) => x.start <= asOf && asOf < x.end);
  if (!p) return new Decimal(0);
  const h = await holdingOf(sql, accountId, code);
  const [recv] = await sql<{ id: number }[]>`
    select a.id from wm_accounts a join wm_accounts parent on parent.id = a.parent_id
    join wm_accounts acc on acc.id = ${accountId}
    where parent.name = 'Phải thu lãi' and a.name = ${`${code} · `} || acc.name`;
  const traded = recv ? await tradedInterest(sql, recv.id, p, asOf) : new Decimal(0);
  return bondAccrued(b, p, h, asOf).plus(traded);
}

export type { Position as BondPosition };
export const bondPositions = positions;

/** Ensure `sql` is unused when only types are needed. */
export type _Sql = Sql;
