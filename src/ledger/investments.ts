/**
 * Investments (SPEC "Đầu tư và cập nhật giá"): instruments, buying (a lot per purchase, fee in the
 * cost), selling (average cost by default, FIFO per account; realised gain to income, fees and tax
 * as their own lines), manual prices, and revaluation of hand-valued assets.
 *
 * Every purchase and sale goes through "Vốn chủ:Trung gian mua bán tài sản" so that each commodity
 * balances on its own, as the database requires. That account's balance is the open positions at
 * cost: selling everything brings it back to zero.
 */
import type { Sql, Tx } from '@/src/db/client';
import { accountByPath } from './accounts';
import { LedgerError } from './errors';
import { Decimal, dec, toDb } from './money';
import { inTransaction, insertTransaction, type PostingInput } from './transactions';
import type { Account, IsoDate } from './types';
import type { CommodityInfo } from './valuation';

export const TRADING_ACCOUNT = 'Vốn chủ:Trung gian mua bán tài sản';
export const REALISED_ACCOUNT = 'Thu nhập:Lãi/lỗ đầu tư đã thực hiện';
export const FEE_ACCOUNT = 'Chi phí:Phí và thuế đầu tư:Phí giao dịch';
export const SALE_TAX_ACCOUNT = 'Chi phí:Phí và thuế đầu tư:Thuế bán chứng khoán';
export const REVALUATION_ACCOUNT = 'Vốn chủ:Đánh giá lại tài sản';
export const OPENING_ACCOUNT = 'Vốn chủ:Số dư đầu kỳ';

/** Serialises buys and sales, so two sales never take the same part of a lot. */
const LOT_LOCK = 7_700_002;
export const lockLots = (tx: Tx) => tx`select pg_advisory_xact_lock(${LOT_LOCK})`;

export type InstrumentKind = Exclude<CommodityInfo['kind'], 'fiat'>;

export interface NewInstrument {
  code: string;
  name: string;
  kind: InstrumentKind;
  /** Quote currency of its price (VND, USD). */
  quote: string;
  decimals?: number;
  unit?: string | null;
  priceProvider?: string | null;
  providerSymbol?: string | null;
  bond?: {
    faceValue: Decimal;
    couponRate: Decimal;
    couponFreq: number;
    issuedOn: IsoDate;
    maturesOn: IsoDate;
    issuer?: string | null;
    dayCount?: 'act365' | 'act360' | 'actact' | '30_360';
  };
}

const CODE = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;

/** Create an instrument (FPT, E1VFVN30, BTC, SJC-1L, a bond). Creating it again changes nothing. */
export async function ensureInstrument(sql: Tx, input: NewInstrument): Promise<void> {
  const code = input.code.trim().toUpperCase();
  if (!CODE.test(code)) throw new LedgerError('invalid_input', `mã "${input.code}" chỉ gồm chữ in hoa, số, . _ -`);
  if (!input.name.trim()) throw new LedgerError('invalid_input', 'thiếu tên');
  const [quote] = await sql<{ kind: string }[]>`select kind from wm_commodities where code = ${input.quote}`;
  if (quote?.kind !== 'fiat') throw new LedgerError('invalid_input', `đồng yết giá ${input.quote} không phải tiền tệ`);
  const b = input.bond;
  if ((input.kind === 'bond') !== Boolean(b)) throw new LedgerError('invalid_input', 'trái phiếu cần mệnh giá, coupon, kỳ trả lãi, ngày phát hành và đáo hạn');
  if (b && (b.faceValue.lte(0) || b.couponRate.lt(0) || ![1, 2, 4, 12].includes(b.couponFreq) || b.maturesOn <= b.issuedOn)) {
    throw new LedgerError('invalid_input', 'điều khoản trái phiếu không hợp lệ');
  }
  await sql`
    insert into wm_commodities (code, name, kind, decimals, quote, unit, price_provider, provider_symbol,
                                face_value, coupon_rate, coupon_freq, issued_on, matures_on, issuer, day_count)
    values (${code}, ${input.name.trim()}, ${input.kind}, ${input.decimals ?? defaultDecimals(input.kind)}, ${input.quote},
            ${input.unit ?? null}, ${input.priceProvider === undefined ? defaultProvider(input.kind, input.quote) : input.priceProvider},
            ${input.providerSymbol ?? defaultSymbol(input.kind, code)},
            ${b ? toDb(b.faceValue) : null}, ${b ? b.couponRate.toFixed() : null}, ${b?.couponFreq ?? null},
            ${b?.issuedOn ?? null}, ${b?.maturesOn ?? null}, ${b?.issuer ?? null}, ${b ? (b.dayCount ?? 'act365') : null})
    on conflict (code) do nothing`;
}

/** Where prices come from unless chosen otherwise (SPEC: bonds have none, they use trades or cost). */
export function defaultProvider(kind: InstrumentKind, quote: string): string | null {
  if (kind === 'stock' || kind === 'etf') return quote === 'VND' ? 'vn-stock' : 'intl-stock';
  if (kind === 'fund') return 'fund';
  if (kind === 'metal') return 'gold';
  if (kind === 'crypto') return 'crypto';
  return null;
}

const COINGECKO_IDS: Record<string, string> = { BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', BNB: 'binancecoin', SOL: 'solana', XRP: 'ripple', USDC: 'usd-coin' };
const defaultSymbol = (kind: InstrumentKind, code: string): string | null =>
  kind === 'crypto' ? (COINGECKO_IDS[code] ?? code.toLowerCase()) : kind === 'metal' ? 'SJC' : null;

const defaultDecimals = (kind: InstrumentKind) => (kind === 'crypto' ? 8 : kind === 'fund' || kind === 'metal' ? 4 : 0);

export async function setPriceSource(sql: Tx, code: string, provider: string | null, symbol: string | null): Promise<void> {
  await sql`update wm_commodities set price_provider = ${provider}, provider_symbol = ${symbol} where code = ${code}`;
}

interface Instrument {
  code: string;
  kind: string;
  decimals: number;
  quote: string | null;
}

async function instrument(tx: Tx, code: string): Promise<Instrument> {
  const [c] = await tx<Instrument[]>`select code, kind, decimals, quote from wm_commodities where code = ${code}`;
  if (!c) throw new LedgerError('not_found', `chưa có mã ${code}`);
  if (c.kind === 'fiat') throw new LedgerError('invalid_input', `${code} là tiền tệ, không mua bán như tài sản`);
  return c;
}

async function fiat(tx: Tx, code: string): Promise<string> {
  const [c] = await tx<{ kind: string }[]>`select kind from wm_commodities where code = ${code}`;
  if (c?.kind !== 'fiat') throw new LedgerError('invalid_input', `${code} không phải tiền tệ`);
  return code;
}

async function decimalsOf(tx: Tx, code: string): Promise<number> {
  const [c] = await tx<{ decimals: number }[]>`select decimals from wm_commodities where code = ${code}`;
  if (!c) throw new LedgerError('not_found', `chưa có loại tiền ${code}`);
  return c.decimals;
}

async function accountRow(tx: Tx, id: number) {
  const [a] = await tx<(Pick<Account, 'id' | 'bookId' | 'name' | 'type' | 'subtype' | 'currency' | 'isPlaceholder'> & { costMethod: 'avg' | 'fifo' | null })[]>`
    select id, book_id as "bookId", name, type, subtype, currency, is_placeholder as "isPlaceholder",
           cost_method as "costMethod"
    from wm_accounts where id = ${id}`;
  if (!a) throw new LedgerError('not_found', `không có tài khoản ${id}`);
  return a;
}

async function personalAccount(tx: Tx, path: string): Promise<number> {
  return (await accountByPath(tx, 'personal', path)).id;
}

function checkQuantity(q: Decimal, decimals: number, what = 'số lượng'): void {
  if (q.lte(0)) throw new LedgerError('invalid_input', `${what} phải lớn hơn 0`);
  if (q.decimalPlaces() > decimals) throw new LedgerError('invalid_input', `${what} có quá ${decimals} chữ số thập phân`);
}

function checkMoney(v: Decimal, decimals: number, what: string): void {
  if (v.isNegative()) throw new LedgerError('invalid_input', `${what} không âm`);
  if (v.decimalPlaces() > decimals) throw new LedgerError('invalid_input', `${what} có quá ${decimals} chữ số thập phân`);
}

async function investmentAccount(tx: Tx, accountId: number) {
  const a = await accountRow(tx, accountId);
  if (a.isPlaceholder || a.type !== 'asset' || a.currency !== null) {
    throw new LedgerError('invalid_input', `"${a.name}" phải là tài khoản tài sản lá không cố định loại tiền (ví dụ Đầu tư:Chứng khoán VN)`);
  }
  return a;
}

async function cashAccount(tx: Tx, accountId: number, bookId: number) {
  const a = await accountRow(tx, accountId);
  if (a.isPlaceholder || !a.currency) throw new LedgerError('invalid_input', `"${a.name}" phải là tài khoản tiền có loại tiền cố định`);
  if (a.bookId !== bookId) throw new LedgerError('invalid_input', 'tài khoản tiền và tài khoản đầu tư phải cùng sổ');
  return a as typeof a & { currency: string };
}

export interface BuyInput {
  accountId: number;
  /**
   * Where the money came from: a cash account, or { opening: 'VND' } for a position held before the
   * ledger began (the cost goes against Vốn chủ:Số dư đầu kỳ, like an opening balance).
   */
  cashAccountId: number | { opening: string };
  commodity: string;
  quantity: Decimal;
  /** Price per unit, in the cash account's currency, before fees. */
  price: Decimal;
  fee?: Decimal;
  /** Bonds bought between coupon dates: interest already accrued, paid to the seller. */
  accruedInterest?: { amount: Decimal; receivableAccountId: number };
  occurredOn: IsoDate;
  description?: string;
  /** Idempotency key for imports; manual entries leave it out. */
  key?: string;
}

export interface TradeResult {
  transactionId: number;
  created: boolean;
}

/** Buy: a new lot, cost = round(quantity × price) + fee. */
export async function buy(sql: Sql, input: BuyInput): Promise<TradeResult & { lotId: number | null }> {
  return inTransaction(sql, (tx) => buyInTx(tx, input));
}

/** buy() inside a transaction the caller already holds (addBond declares the bond first). */
export async function buyInTx(tx: Tx, input: BuyInput): Promise<TradeResult & { lotId: number | null }> {
  await lockLots(tx);
  const inv = await investmentAccount(tx, input.accountId);
  const cash =
    typeof input.cashAccountId === 'number'
      ? await cashAccount(tx, input.cashAccountId, inv.bookId)
      : { id: await personalAccount(tx, OPENING_ACCOUNT), currency: await fiat(tx, input.cashAccountId.opening) };
  const ins = await instrument(tx, input.commodity);
  const cd = await decimalsOf(tx, cash.currency);
  checkQuantity(input.quantity, ins.decimals);
  if (input.price.lte(0)) throw new LedgerError('invalid_input', 'giá phải lớn hơn 0');
  const fee = input.fee ?? new Decimal(0);
  checkMoney(fee, cd, 'phí');
  const gross = input.quantity.times(input.price).toDecimalPlaces(cd);
  const cost = gross.plus(fee);
  const accrued = input.accruedInterest?.amount ?? new Decimal(0);
  checkMoney(accrued, cd, 'lãi dồn tích');
  const trading = await personalAccount(tx, TRADING_ACCOUNT);

  const postings: PostingInput[] = [
    { accountId: inv.id, amount: input.quantity, commodity: ins.code, costAmount: cost, costCommodity: cash.currency },
    { accountId: trading, amount: input.quantity.neg(), commodity: ins.code },
    { accountId: trading, amount: cost, commodity: cash.currency },
    { accountId: cash.id, amount: cost.plus(accrued).neg(), commodity: cash.currency },
  ];
  if (!accrued.isZero() && input.accruedInterest) {
    postings.push({ accountId: input.accruedInterest.receivableAccountId, amount: accrued, commodity: cash.currency, memo: 'lãi dồn tích mua lại' });
  }
  const r = await insertTransaction(tx, {
    bookId: inv.bookId,
    occurredOn: input.occurredOn,
    description: input.description?.trim() || `Mua ${input.quantity.toFixed()} ${ins.code}`,
    source: 'trade',
    idempotencyKey: input.key ?? null,
    postings,
  });
  if (!r.created) {
    const [lot] = await tx<{ id: number }[]>`select id from wm_lots where transaction_id = ${r.id}`;
    return { transactionId: r.id, created: false, lotId: lot?.id ?? null };
  }
  const [lot] = await tx<{ id: number }[]>`
    insert into wm_lots (account_id, commodity, acquired_on, quantity, unit_cost, trade_price, cost_commodity, cost, transaction_id)
    values (${inv.id}, ${ins.code}, ${input.occurredOn}, ${toDb(input.quantity)},
            ${toDb(cost.div(input.quantity).toDecimalPlaces(8))}, ${toDb(input.price.toDecimalPlaces(8))},
            ${cash.currency}, ${toDb(cost)}, ${r.id})
    returning id`;
  await recordTradePrice(tx, ins, cash.currency, input.occurredOn, input.price);
  return { transactionId: r.id, created: true, lotId: lot?.id ?? null };
}

/** The trade's own price, the fallback when no provider or manual price exists that day. */
async function recordTradePrice(tx: Tx, ins: Instrument, currency: string, on: IsoDate, price: Decimal): Promise<void> {
  if (ins.quote !== currency) return;
  await tx`
    insert into wm_prices (commodity, quote, on_date, price, source)
    values (${ins.code}, ${currency}, ${on}, ${toDb(price.toDecimalPlaces(8))}, 'trade')
    on conflict (commodity, quote, on_date, source) do update set price = excluded.price, fetched_at = now()`;
}

export interface OpenLot {
  id: number;
  acquiredOn: IsoDate;
  quantity: Decimal;
  cost: Decimal;
  /** What is left: quantity and cost not yet taken by live sales. */
  remaining: Decimal;
  remainingCost: Decimal;
  costCommodity: string;
  unitCost: Decimal;
  tradePrice: Decimal;
}

/**
 * Lots of one commodity in one account, oldest first, as of `asOf` (default: everything recorded).
 * Lots and sales whose entries were reversed do not count.
 */
export async function lotsOf(tx: Tx, accountId: number, commodity: string, asOf?: IsoDate): Promise<OpenLot[]> {
  const rows = await tx<{ id: number; acquiredOn: string; quantity: string; cost: string; costCommodity: string; unitCost: string; tradePrice: string; takenQty: string; takenCost: string }[]>`
    select l.id, l.acquired_on::text as "acquiredOn", l.quantity::text as quantity, l.cost::text as cost,
           l.cost_commodity as "costCommodity", l.unit_cost::text as "unitCost", l.trade_price::text as "tradePrice",
           coalesce(sum(d.quantity) filter (where dt.id is not null), 0)::text as "takenQty",
           coalesce(sum(d.cost) filter (where dt.id is not null), 0)::text as "takenCost"
    from wm_lots l
    join wm_transactions lt on lt.id = l.transaction_id and lt.status = 'posted'
    left join wm_lot_disposals d on d.lot_id = l.id
    left join wm_transactions dt on dt.id = d.transaction_id and dt.status = 'posted'
      ${asOf ? tx`and dt.occurred_on <= ${asOf}` : tx``}
      and not exists (select 1 from wm_transactions r where r.reverses_id = dt.id and r.status = 'posted')
    where l.account_id = ${accountId} and l.commodity = ${commodity}
      ${asOf ? tx`and l.acquired_on <= ${asOf}` : tx``}
      and not exists (select 1 from wm_transactions r where r.reverses_id = l.transaction_id and r.status = 'posted')
    group by l.id
    order by l.acquired_on, l.id`;
  return rows.map((r) => ({
    id: r.id,
    acquiredOn: r.acquiredOn,
    quantity: dec(r.quantity),
    cost: dec(r.cost),
    remaining: dec(r.quantity).minus(r.takenQty),
    remainingCost: dec(r.cost).minus(r.takenCost),
    costCommodity: r.costCommodity,
    unitCost: dec(r.unitCost),
    tradePrice: dec(r.tradePrice),
  }));
}

export interface SellInput {
  accountId: number;
  cashAccountId: number;
  commodity: string;
  quantity: Decimal;
  /** Price per unit before fees, in the cash account's currency. */
  price: Decimal;
  fee?: Decimal;
  tax?: Decimal;
  occurredOn: IsoDate;
  description?: string;
  key?: string;
}

export interface SaleResult extends TradeResult {
  costReleased: Decimal;
  realised: Decimal;
  method: 'avg' | 'fifo';
}

interface Take {
  lotId: number;
  quantity: Decimal;
  cost: Decimal;
}

/**
 * Which parts of which lots a sale takes, and at what cost. Quantities always come from the oldest
 * lots first; the cost is the average of what is held (avg) or each lot's own (fifo). Costs are
 * rounded to the cost currency; selling everything releases exactly what is left.
 */
export function planSale(lots: OpenLot[], quantity: Decimal, method: 'avg' | 'fifo', costDecimals: number): { takes: Take[]; cost: Decimal } {
  const held = lots.reduce((t, l) => t.plus(l.remaining), new Decimal(0));
  const heldCost = lots.reduce((t, l) => t.plus(l.remainingCost), new Decimal(0));
  if (quantity.gt(held)) throw new LedgerError('invalid_input', `chỉ còn ${held.toFixed()} để bán`);
  const all = quantity.eq(held);
  const open = lots.filter((l) => l.remaining.gt(0));
  // Cost left on lots already emptied (rounding under avg) leaves with the first lot taken.
  const residue = lots.filter((l) => l.remaining.isZero()).reduce((t, l) => t.plus(l.remainingCost), new Decimal(0));

  const total =
    method === 'avg'
      ? all
        ? heldCost
        : heldCost.times(quantity).div(held).toDecimalPlaces(costDecimals)
      : null;

  const takes: Take[] = [];
  let left = quantity;
  let released = new Decimal(0);
  for (const l of open) {
    if (left.isZero()) break;
    const q = Decimal.min(left, l.remaining);
    left = left.minus(q);
    const last = left.isZero();
    let cost: Decimal;
    if (method === 'fifo') {
      cost = q.eq(l.remaining) ? l.remainingCost : l.remainingCost.times(q).div(l.remaining).toDecimalPlaces(costDecimals);
      if (takes.length === 0) cost = cost.plus(residue);
    } else {
      const t = total ?? new Decimal(0);
      cost = last ? t.minus(released) : t.times(q).div(quantity).toDecimalPlaces(costDecimals);
    }
    released = released.plus(cost);
    takes.push({ lotId: l.id, quantity: q, cost });
  }
  if (all && method === 'fifo') {
    // Everything leaves: whatever rounding left behind leaves too.
    const diff = heldCost.minus(released);
    const lastTake = takes.at(-1);
    if (!diff.isZero() && lastTake) {
      lastTake.cost = lastTake.cost.plus(diff);
      released = heldCost;
    }
  }
  return { takes, cost: released };
}

/** Sell: realised gain = gross − cost released; fee and tax are their own expense lines. */
export async function sell(sql: Sql, input: SellInput): Promise<SaleResult> {
  return inTransaction(sql, async (tx) => {
    await lockLots(tx);
    const inv = await investmentAccount(tx, input.accountId);
    const cash = await cashAccount(tx, input.cashAccountId, inv.bookId);
    const ins = await instrument(tx, input.commodity);
    const cd = await decimalsOf(tx, cash.currency);
    checkQuantity(input.quantity, ins.decimals);
    if (input.price.lte(0)) throw new LedgerError('invalid_input', 'giá phải lớn hơn 0');
    const fee = input.fee ?? new Decimal(0);
    const tax = input.tax ?? new Decimal(0);
    checkMoney(fee, cd, 'phí');
    checkMoney(tax, cd, 'thuế');
    const method = inv.costMethod ?? 'avg';

    if (input.key) {
      const [prior] = await tx<{ id: number }[]>`select id from wm_transactions where source = 'trade' and idempotency_key = ${input.key}`;
      if (prior) {
        const [d] = await tx<{ cost: string }[]>`select coalesce(sum(cost), 0)::text as cost from wm_lot_disposals where transaction_id = ${prior.id}`;
        const costReleased = dec(d?.cost ?? '0');
        return { transactionId: prior.id, created: false, costReleased, realised: input.quantity.times(input.price).toDecimalPlaces(cd).minus(costReleased), method };
      }
    }

    const lots = (await lotsOf(tx, inv.id, ins.code)).filter((l) => l.acquiredOn <= input.occurredOn);
    const foreign = lots.find((l) => l.costCommodity !== cash.currency);
    if (foreign) throw new LedgerError('invalid_input', `lô của ${ins.code} mua bằng ${foreign.costCommodity}, tiền bán phải về tài khoản ${foreign.costCommodity}`);
    const { takes, cost } = planSale(lots, input.quantity, method, cd);

    const gross = input.quantity.times(input.price).toDecimalPlaces(cd);
    const net = gross.minus(fee).minus(tax);
    const realised = gross.minus(cost);
    const trading = await personalAccount(tx, TRADING_ACCOUNT);
    const postings: PostingInput[] = [
      { accountId: inv.id, amount: input.quantity.neg(), commodity: ins.code, costAmount: cost.neg(), costCommodity: cash.currency },
      { accountId: trading, amount: input.quantity, commodity: ins.code },
    ];
    if (!cost.isZero()) postings.push({ accountId: trading, amount: cost.neg(), commodity: cash.currency });
    if (!net.isZero()) postings.push({ accountId: cash.id, amount: net, commodity: cash.currency });
    if (!fee.isZero()) postings.push({ accountId: await personalAccount(tx, FEE_ACCOUNT), amount: fee, commodity: cash.currency });
    if (!tax.isZero()) postings.push({ accountId: await personalAccount(tx, SALE_TAX_ACCOUNT), amount: tax, commodity: cash.currency });
    if (!realised.isZero()) postings.push({ accountId: await personalAccount(tx, REALISED_ACCOUNT), amount: realised.neg(), commodity: cash.currency });

    const r = await insertTransaction(tx, {
      bookId: inv.bookId,
      occurredOn: input.occurredOn,
      description: input.description?.trim() || `Bán ${input.quantity.toFixed()} ${ins.code}`,
      source: 'trade',
      idempotencyKey: input.key ?? null,
      postings,
    });
    for (const t of takes) {
      await tx`
        insert into wm_lot_disposals (lot_id, transaction_id, quantity, cost)
        values (${t.lotId}, ${r.id}, ${toDb(t.quantity)}, ${toDb(t.cost)})`;
    }
    await recordTradePrice(tx, ins, cash.currency, input.occurredOn, input.price);
    return { transactionId: r.id, created: r.created, costReleased: cost, realised, method };
  });
}

export async function setCostMethod(sql: Tx, accountId: number, method: 'avg' | 'fifo'): Promise<void> {
  const a = await accountRow(sql, accountId);
  if (a.type !== 'asset' || a.currency !== null || a.isPlaceholder) throw new LedgerError('invalid_input', 'chỉ đặt cho tài khoản đầu tư');
  await sql`update wm_accounts set cost_method = ${method} where id = ${accountId}`;
}

/** A manual price (stocks, gold, a bond, a fund NAV). Entering the same day again replaces it. */
export async function setManualPrice(sql: Tx, input: { commodity: string; onDate: IsoDate; price: Decimal }): Promise<void> {
  const [c] = await sql<{ quote: string | null; kind: string }[]>`select quote, kind from wm_commodities where code = ${input.commodity}`;
  if (!c) throw new LedgerError('not_found', `chưa có mã ${input.commodity}`);
  if (c.kind === 'fiat' || !c.quote) throw new LedgerError('invalid_input', 'tỷ giá nhập ở mục tỷ giá');
  if (input.price.lte(0)) throw new LedgerError('invalid_input', 'giá phải lớn hơn 0');
  await sql`
    insert into wm_prices (commodity, quote, on_date, price, source)
    values (${input.commodity}, ${c.quote}, ${input.onDate}, ${toDb(input.price)}, 'manual')
    on conflict (commodity, quote, on_date, source) do update set price = excluded.price, fetched_at = now()`;
}

/**
 * Revalue a hand-valued asset (property, car, private shares, other) to `value` on `onDate`: one
 * entry for the difference against "Vốn chủ:Đánh giá lại tài sản" (source 'revaluation').
 */
export async function revalue(sql: Sql, input: { accountId: number; value: Decimal; onDate: IsoDate; note?: string }): Promise<TradeResult | null> {
  return inTransaction(sql, async (tx) => {
    const a = await accountRow(tx, input.accountId);
    if (a.type !== 'asset' || a.isPlaceholder || !a.currency || !['property', 'other', 'investment', 'insurance'].includes(a.subtype)) {
      throw new LedgerError('invalid_input', 'chỉ đánh giá lại tài sản nhập tay (BĐS, xe, cổ phần riêng, tài sản khác) có loại tiền cố định');
    }
    const [b] = await tx<{ total: string }[]>`
      select coalesce(sum(p.amount), 0)::text as total from wm_postings p join wm_transactions t on t.id = p.transaction_id
      where t.status = 'posted' and p.account_id = ${a.id} and t.occurred_on <= ${input.onDate}`;
    const diff = input.value.minus(dec(b?.total ?? '0'));
    if (diff.isZero()) return null;
    const reval = await personalAccount(tx, REVALUATION_ACCOUNT);
    const r = await insertTransaction(tx, {
      bookId: a.bookId,
      occurredOn: input.onDate,
      description: input.note?.trim() || `Đánh giá lại ${a.name}`,
      source: 'revaluation',
      postings: [
        { accountId: a.id, amount: diff, commodity: a.currency },
        { accountId: reval, amount: diff.neg(), commodity: a.currency },
      ],
    });
    return { transactionId: r.id, created: r.created };
  });
}
