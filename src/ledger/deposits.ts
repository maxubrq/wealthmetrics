/**
 * Term deposits (SPEC "Lãi dồn tích"). A deposit period lives in wm_deposits; its principal in a
 * leaf under "Tài sản:Tiền gửi có kỳ hạn", its booked accrued interest in a leaf under
 * "Tài sản:Phải thu lãi".
 *
 * - Month ends: Phải thu lãi + / Thu nhập:Lãi tiền gửi − for the period's cumulative interest
 *   since the previous month end (source 'accrual', key per deposit and date).
 * - Interest dates and maturity: a 'schedule' proposal in the inbox that matches the bank line.
 * - Closing early: booked from the amount actually received.
 */
import type { Sql, Tx } from '@/src/db/client';
import { accountByPath, createAccount } from './accounts';
import { accrualPoints, addDays, addMonths, days, type DayCount, interest, periods, type Period, wholeMonths } from './accrual';
import { LedgerError } from './errors';
import { insertScheduled } from './inbox/scheduled';
import { lockInbox, type ProposalLine } from './inbox/store';
import { Decimal, dec, toDb } from './money';
import { inTransaction, insertTransaction, type PostingInput, type RecordResult } from './transactions';
import type { IsoDate } from './types';

export const DEPOSIT_INCOME = 'Thu nhập:Lãi tiền gửi';
export const DEPOSITS_PARENT = 'Tài sản:Tiền gửi có kỳ hạn';
export const RECEIVABLE_PARENT = 'Tài sản:Phải thu lãi';
export const DEPOSIT_FEE_ACCOUNT = 'Chi phí:Phí và thuế đầu tư:Phí và thuế tiền gửi';
export const OPENING_EQUITY_PATH = 'Vốn chủ:Số dư đầu kỳ';

export interface Deposit {
  id: number;
  accountId: number;
  receivableAccountId: number;
  payoutAccountId: number;
  principal: Decimal;
  currency: string;
  rate: Decimal;
  dayCount: DayCount;
  openedOn: IsoDate;
  /** Null only for manual-interest deposits. */
  maturesOn: IsoDate | null;
  interestMode: 'at_maturity' | 'periodic' | 'manual';
  periodMonths: number | null;
  rollover: 'none' | 'principal' | 'principal_interest';
  earlyRate: Decimal;
  previousId: number | null;
  closedOn: IsoDate | null;
  closeKind: 'matured' | 'rolled' | 'early' | null;
  name: string;
  bookId: number;
  decimals: number;
}

const COLUMNS = (sql: Tx) => sql`
  d.id, d.account_id as "accountId", d.receivable_account_id as "receivableAccountId",
  d.payout_account_id as "payoutAccountId", d.principal::text as principal, d.currency, d.rate::text as rate,
  d.day_count as "dayCount", d.opened_on::text as "openedOn", d.matures_on::text as "maturesOn",
  d.interest_mode as "interestMode", d.period_months as "periodMonths", d.rollover, d.early_rate::text as "earlyRate",
  d.previous_id as "previousId", d.closed_on::text as "closedOn", d.close_kind as "closeKind",
  a.name, a.book_id as "bookId", c.decimals`;

type Row = Omit<Deposit, 'principal' | 'rate' | 'earlyRate'> & { principal: string; rate: string; earlyRate: string };
const toDeposit = (r: Row): Deposit => ({ ...r, principal: dec(r.principal), rate: dec(r.rate), earlyRate: dec(r.earlyRate) });

export async function listDeposits(sql: Tx, opts: { open?: boolean } = {}): Promise<Deposit[]> {
  const rows = await sql<Row[]>`
    select ${COLUMNS(sql)} from wm_deposits d join wm_accounts a on a.id = d.account_id
    join wm_commodities c on c.code = d.currency
    ${opts.open ? sql`where d.closed_on is null` : sql``}
    order by d.matures_on nulls last, d.id`;
  return rows.map(toDeposit);
}

export async function getDeposit(sql: Tx, id: number): Promise<Deposit> {
  const [r] = await sql<Row[]>`
    select ${COLUMNS(sql)} from wm_deposits d join wm_accounts a on a.id = d.account_id
    join wm_commodities c on c.code = d.currency where d.id = ${id}`;
  if (!r) throw new LedgerError('not_found', `không có sổ tiết kiệm #${id}`);
  return toDeposit(r);
}

export const depositPeriods = (d: Pick<Deposit, 'openedOn' | 'maturesOn' | 'interestMode' | 'periodMonths'>): Period[] =>
  d.interestMode === 'manual' || !d.maturesOn ? [] : periods(d.openedOn, d.maturesOn, d.interestMode === 'periodic' ? d.periodMonths : null);

/** Cumulative interest of a period through the end of `through` (capped at the period end). */
const accrued = (d: Deposit, p: Period, through: IsoDate) => {
  const end = addDays(through, 1) < p.end ? addDays(through, 1) : p.end;
  return interest(d.principal, d.rate, d.dayCount, p.start, end, d.decimals);
};

export interface NewDeposit {
  name: string;
  institution?: string | null;
  currency: string;
  principal: Decimal;
  /** Annual rate as a fraction (0.06 = 6 %/năm). Optional (0) for manual-interest deposits. */
  rate?: Decimal;
  dayCount?: DayCount;
  openedOn: IsoDate;
  /** Either the maturity date or the term in months. */
  maturesOn?: IsoDate;
  termMonths?: number;
  interestMode?: 'at_maturity' | 'periodic' | 'manual';
  periodMonths?: number | null;
  rollover?: 'none' | 'principal' | 'principal_interest';
  earlyRate?: Decimal;
  payoutAccountId: number;
  /** Where the money came from: a transfer from an account, or already held (opening balance). */
  funding: { accountId: number } | 'opening';
}

/** Open a deposit: the two leaf accounts, the terms, and the entry that moves the principal in. */
export async function createDeposit(sql: Sql, input: NewDeposit): Promise<{ depositId: number; accountId: number; receivableAccountId: number; transactionId: number }> {
  return inTransaction(sql, async (tx) => {
    const mode = input.interestMode ?? 'at_maturity';
    const manual = mode === 'manual';
    const rate = input.rate ?? new Decimal(0);
    const maturesOn = input.maturesOn ?? (input.termMonths ? addMonths(input.openedOn, input.termMonths) : null);
    if (manual ? maturesOn !== null && maturesOn <= input.openedOn : !maturesOn || maturesOn <= input.openedOn) {
      throw new LedgerError('invalid_input', 'thiếu kỳ hạn hoặc ngày đáo hạn không sau ngày gửi');
    }
    if (!manual && !input.rate) throw new LedgerError('invalid_input', 'thiếu lãi suất');
    if (manual && (input.rollover ?? 'none') !== 'none') throw new LedgerError('invalid_input', 'khoản nhập lãi tay không tái tục tự động');
    if (input.principal.lte(0)) throw new LedgerError('invalid_input', 'số tiền gửi phải lớn hơn 0');
    if (rate.lt(0) || rate.gte(1)) throw new LedgerError('invalid_input', 'lãi suất là tỷ lệ năm, ví dụ 0,06 cho 6 %/năm');
    if (mode === 'periodic' && !(input.periodMonths && input.periodMonths > 0)) throw new LedgerError('invalid_input', 'trả lãi định kỳ cần số tháng mỗi kỳ');

    const parent = await accountByPath(tx, 'personal', DEPOSITS_PARENT);
    const recvParent = await accountByPath(tx, 'personal', RECEIVABLE_PARENT);
    const account = await createAccount(tx, { parentId: parent.id, name: input.name, subtype: 'deposit', currency: input.currency, institution: input.institution ?? null, openedOn: input.openedOn });
    const receivable = await createAccount(tx, { parentId: recvParent.id, name: input.name, subtype: 'receivable', currency: input.currency, institution: input.institution ?? null });

    const [row] = await tx<{ id: number }[]>`
      insert into wm_deposits (account_id, receivable_account_id, payout_account_id, principal, currency, rate, day_count,
                               opened_on, matures_on, interest_mode, period_months, rollover, early_rate)
      values (${account.id}, ${receivable.id}, ${input.payoutAccountId}, ${toDb(input.principal)}, ${input.currency},
              ${rate.toFixed()}, ${input.dayCount ?? 'act365'}, ${input.openedOn}, ${maturesOn}, ${mode},
              ${mode === 'periodic' ? input.periodMonths ?? null : null}, ${input.rollover ?? 'none'},
              ${(input.earlyRate ?? new Decimal(0)).toFixed()})
      returning id`;
    if (!row) throw new Error('deposit insert returned nothing');

    const from = input.funding === 'opening' ? (await accountByPath(tx, 'personal', OPENING_EQUITY_PATH)).id : input.funding.accountId;
    const t = await insertTransaction(tx, {
      occurredOn: input.openedOn,
      description: `Gửi tiết kiệm ${input.name}`,
      source: input.funding === 'opening' ? 'opening' : 'deposit',
      idempotencyKey: `deposit:${row.id}:open`,
      postings: [
        { accountId: account.id, amount: input.principal, commodity: input.currency },
        { accountId: from, amount: input.principal.neg(), commodity: input.currency },
      ],
    });
    return { depositId: row.id, accountId: account.id, receivableAccountId: receivable.id, transactionId: t.id };
  });
}

/** Month-end accrual entries a deposit should have through `upTo` (pure; amounts may be zero). */
export function depositAccruals(d: Deposit, upTo: IsoDate): { on: IsoDate; amount: Decimal }[] {
  const stop = d.closedOn && d.closedOn <= upTo ? addDays(d.closedOn, -1) : upTo;
  const out: { on: IsoDate; amount: Decimal }[] = [];
  for (const p of depositPeriods(d)) {
    let prev = new Decimal(0);
    for (const l of accrualPoints(p, stop)) {
      const cum = accrued(d, p, l);
      out.push({ on: l, amount: cum.minus(prev) });
      prev = cum;
    }
  }
  return out;
}

const incomeAccount = (tx: Tx) => accountByPath(tx, 'personal', DEPOSIT_INCOME).then((a) => a.id);

/** Book every missing month-end accrual of every deposit through `upTo`. Idempotent. */
export async function accrueDeposits(tx: Tx, upTo: IsoDate): Promise<number> {
  const income = await incomeAccount(tx);
  let n = 0;
  for (const d of await listDeposits(tx)) {
    if (d.interestMode === 'manual') continue;
    for (const a of depositAccruals(d, upTo)) {
      if (a.amount.isZero()) continue;
      const r = await insertTransaction(tx, {
        bookId: d.bookId,
        occurredOn: a.on,
        description: `Lãi dồn tích ${d.name} đến ${a.on}`,
        source: 'accrual',
        idempotencyKey: `deposit:${d.id}:${a.on}`,
        postings: [
          { accountId: d.receivableAccountId, amount: a.amount, commodity: d.currency },
          { accountId: income, amount: a.amount.neg(), commodity: d.currency },
        ],
      });
      if (r.created) n++;
    }
  }
  return n;
}

/** Interest of a period, what month ends booked of it, and the rest. */
export function settlement(d: Deposit, p: Period): { total: Decimal; booked: Decimal; rest: Decimal } {
  const total = interest(d.principal, d.rate, d.dayCount, p.start, p.end, d.decimals);
  const points = accrualPoints(p, p.end);
  const last = points.at(-1);
  const booked = last ? accrued(d, p, last) : new Decimal(0);
  return { total, booked, rest: total.minus(booked) };
}

export const scheduleKeyOf = (d: Pick<Deposit, 'id'>, p: Period) => `deposit:${d.id}:${p.final ? 'maturity' : 'interest'}:${p.end}`;

/** The lines of a deposit's interest date or maturity. */
export async function depositScheduleLines(tx: Tx, d: Deposit, p: Period): Promise<ProposalLine[]> {
  const { total, booked, rest } = settlement(d, p);
  const income = await incomeAccount(tx);
  const lines: ProposalLine[] = [];
  const add = (accountId: number, amount: Decimal, role: ProposalLine['role'], memo?: string) => {
    if (!amount.isZero()) lines.push({ accountId, amount: toDb(amount), commodity: d.currency, role, memo: memo ?? null });
  };
  if (!p.final || d.rollover === 'principal') {
    add(d.payoutAccountId, total, 'event', 'tiền lãi');
  } else if (d.rollover === 'principal_interest') {
    add(d.accountId, total, 'event', 'lãi nhập gốc');
  } else {
    add(d.payoutAccountId, d.principal.plus(total), 'event', 'gốc và lãi');
    add(d.accountId, d.principal.neg(), 'counter', 'tất toán gốc');
  }
  add(d.receivableAccountId, booked.neg(), 'counter', 'lãi đã dồn tích');
  add(income, rest.neg(), 'counter', 'lãi phần còn lại');
  return lines;
}

/**
 * Put interest dates and maturities due by `today + horizonDays` into the inbox, once each.
 * Returns how many proposals were created.
 */
export async function scheduleDeposits(tx: Tx, today: IsoDate, horizonDays = 31): Promise<number> {
  await lockInbox(tx);
  const until = addDays(today, horizonDays);
  let n = 0;
  for (const d of await listDeposits(tx, { open: true })) {
    if (d.interestMode === 'manual') continue;
    for (const p of depositPeriods(d)) {
      if (p.end > until) break;
      const key = scheduleKeyOf(d, p);
      const [exists] = await tx`select 1 from wm_proposals where schedule_key = ${key}`;
      if (exists) continue;
      const lines = await depositScheduleLines(tx, d, p);
      if (lines.length < 2) continue;
      const what = p.final ? (d.rollover === 'none' ? 'Đáo hạn' : 'Đáo hạn, tái tục') : 'Trả lãi';
      if (await insertScheduled(tx, { kind: 'schedule', bookId: d.bookId, occurredOn: p.end, dueOn: p.end, description: `${what} ${d.name}`, lines, scheduleKey: key })) n++;
    }
  }
  return n;
}

/** After a deposit's maturity is approved: close it, and start the next period when it rolls over. */
export async function afterDepositApproved(tx: Tx, key: string): Promise<void> {
  const m = /^deposit:(\d+):maturity:(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (!m) return;
  const d = await getDeposit(tx, parseInt(m[1] ?? '0', 10));
  if (d.closedOn) return;
  const on = m[2] ?? d.maturesOn;
  if (!on || !d.maturesOn) return;
  await tx`update wm_deposits set closed_on = ${on}, close_kind = ${d.rollover === 'none' ? 'matured' : 'rolled'} where id = ${d.id}`;
  if (d.rollover === 'none') return;
  const months = wholeMonths(d.openedOn, d.maturesOn);
  const next = months ? addMonths(on, months) : addDays(on, days(d.openedOn, d.maturesOn));
  const final = depositPeriods(d).at(-1);
  const principal = d.rollover === 'principal_interest' && final ? d.principal.plus(settlement(d, final).total) : d.principal;
  await tx`
    insert into wm_deposits (account_id, receivable_account_id, payout_account_id, principal, currency, rate, day_count,
                             opened_on, matures_on, interest_mode, period_months, rollover, early_rate, previous_id)
    values (${d.accountId}, ${d.receivableAccountId}, ${d.payoutAccountId}, ${toDb(principal)}, ${d.currency},
            ${d.rate.toFixed()}, ${d.dayCount}, ${on}, ${next}, ${d.interestMode}, ${d.periodMonths}, ${d.rollover},
            ${d.earlyRate.toFixed()}, ${d.id})`;
}

/** Interest a deposit has earned in its current period through the end of `asOf`, booked or not. */
export function accruedToDate(d: Deposit, asOf: IsoDate): Decimal {
  if (d.closedOn && d.closedOn <= asOf) return new Decimal(0);
  const p = depositPeriods(d).find((x) => x.start <= asOf && asOf < x.end);
  return p ? accrued(d, p, asOf) : new Decimal(0);
}

/** Suggested amount when closing early: principal + non-term interest for the current period. */
export function earlyCloseSuggestion(d: Deposit, on: IsoDate): Decimal {
  const p = depositPeriods(d).find((x) => x.start <= on && on < x.end) ?? depositPeriods(d)[0];
  const start = p?.start ?? d.openedOn;
  return d.principal.plus(interest(d.principal, d.earlyRate, d.dayCount, start, on, d.decimals));
}

/**
 * Close before maturity, booked from what the bank actually paid: payout + received / deposit −
 * principal / receivable − everything accrued / interest income ± the difference.
 */
export async function closeDepositEarly(sql: Sql, input: { depositId: number; onDate: IsoDate; received: Decimal }): Promise<{ transactionId: number }> {
  return inTransaction(sql, async (tx) => {
    await lockInbox(tx);
    const d = await getDeposit(tx, input.depositId);
    if (d.closedOn) throw new LedgerError('invalid_input', `sổ ${d.name} đã đóng ngày ${d.closedOn}`);
    if (d.interestMode === 'manual') throw new LedgerError('invalid_input', `sổ ${d.name} nhập lãi tay, dùng đóng sổ thay vì tất toán trước hạn`);
    if (!d.maturesOn || input.onDate <= d.openedOn || input.onDate >= d.maturesOn) throw new LedgerError('invalid_input', 'ngày tất toán trước hạn phải nằm trong kỳ hạn');
    if (input.received.lte(0)) throw new LedgerError('invalid_input', 'số tiền nhận phải lớn hơn 0');
    // Accruals through the month end before the closing day; nothing after it.
    await tx`update wm_deposits set closed_on = ${input.onDate}, close_kind = 'early' where id = ${d.id}`;
    await accrueDeposits(tx, input.onDate);
    const [bal] = await tx<{ total: string }[]>`
      select coalesce(sum(p.amount), 0)::text as total from wm_postings p join wm_transactions t on t.id = p.transaction_id
      where t.status = 'posted' and p.account_id = ${d.receivableAccountId} and t.occurred_on <= ${input.onDate}`;
    const receivable = dec(bal?.total ?? '0');
    const income = input.received.minus(d.principal).minus(receivable);
    const postings: PostingInput[] = [
      { accountId: d.payoutAccountId, amount: input.received, commodity: d.currency },
      { accountId: d.accountId, amount: d.principal.neg(), commodity: d.currency },
    ];
    if (!receivable.isZero()) postings.push({ accountId: d.receivableAccountId, amount: receivable.neg(), commodity: d.currency });
    if (!income.isZero()) postings.push({ accountId: await incomeAccount(tx), amount: income.neg(), commodity: d.currency });
    const r = await insertTransaction(tx, {
      bookId: d.bookId,
      occurredOn: input.onDate,
      description: `Tất toán trước hạn ${d.name}`,
      source: 'deposit',
      idempotencyKey: `deposit:${d.id}:early`,
      postings,
    });
    await tx`update wm_proposals set status = 'skipped' where status = 'pending' and schedule_key like ${`deposit:${d.id}:%`}`;
    return { transactionId: r.id };
  });
}


async function manualDeposit(tx: Tx, id: number): Promise<Deposit> {
  const d = await getDeposit(tx, id);
  if (d.interestMode !== 'manual') throw new LedgerError('invalid_input', `sổ ${d.name} không nhập lãi tay`);
  return d;
}

/**
 * One interest receipt of a manual-interest deposit: destination + net / interest income − gross /
 * deposit fee account + fee and tax (SPEC "Khoản gửi nhập lãi tay").
 */
export async function recordDepositInterest(
  sql: Sql,
  input: { depositId: number; onDate: IsoDate; gross: Decimal; fee?: Decimal; tax?: Decimal; into?: 'deposit' | 'payout'; idempotencyKey: string },
): Promise<RecordResult> {
  return inTransaction(sql, async (tx) => {
    const d = await manualDeposit(tx, input.depositId);
    const fee = input.fee ?? new Decimal(0);
    const tax = input.tax ?? new Decimal(0);
    if (!input.idempotencyKey.trim()) throw new LedgerError('invalid_input', 'thiếu khoá chống ghi trùng');
    if (d.closedOn) throw new LedgerError('invalid_input', `sổ ${d.name} đã đóng ngày ${d.closedOn}`);
    if (input.onDate < d.openedOn) throw new LedgerError('invalid_input', 'ngày nhận lãi trước ngày gửi');
    if (input.gross.lte(0)) throw new LedgerError('invalid_input', 'lãi gộp phải lớn hơn 0');
    if (fee.lt(0) || tax.lt(0)) throw new LedgerError('invalid_input', 'phí và thuế không được âm');
    if (fee.plus(tax).gt(input.gross)) throw new LedgerError('invalid_input', 'phí và thuế vượt lãi gộp');
    const net = input.gross.minus(fee).minus(tax);
    const postings: PostingInput[] = [
      { accountId: input.into === 'payout' ? d.payoutAccountId : d.accountId, amount: net, commodity: d.currency },
      { accountId: await incomeAccount(tx), amount: input.gross.neg(), commodity: d.currency },
    ];
    if (fee.plus(tax).gt(0)) postings.push({ accountId: (await accountByPath(tx, 'personal', DEPOSIT_FEE_ACCOUNT)).id, amount: fee.plus(tax), commodity: d.currency });
    if (net.isZero()) postings.shift();
    return insertTransaction(tx, {
      bookId: d.bookId,
      occurredOn: input.onDate,
      description: `Lãi tiền gửi ${d.name}`,
      source: 'deposit_interest',
      idempotencyKey: `deposit:${d.id}:interest:${input.idempotencyKey.trim()}`,
      postings,
    });
  });
}

export interface DepositYield {
  depositId: number;
  gross: Decimal;
  feesAndTax: Decimal;
  net: Decimal;
  days: number;
  averageBalance: Decimal;
  /** Null before any interest or when the average balance is 0. */
  annualNetRate: Decimal | null;
}

/**
 * Net yield of a manual-interest deposit through `asOf` (exclusive of the closing day when closed):
 * interest receipts not reversed, over the balance weighted by the days it was held (end-of-day
 * balance of each day in [opened_on, end)).
 */
export async function depositYield(sql: Tx, depositId: number, asOf: IsoDate): Promise<DepositYield> {
  const d = await getDeposit(sql, depositId);
  const end = d.closedOn && d.closedOn < asOf ? d.closedOn : asOf;
  const n = Math.max(1, days(d.openedOn, end));
  const rows = await sql<{ accountId: number; amount: string }[]>`
    select p.account_id as "accountId", p.amount::text as amount
    from wm_transactions t join wm_postings p on p.transaction_id = t.id
    where t.status = 'posted' and t.source = 'deposit_interest' and t.idempotency_key like ${`deposit:${depositId}:%`}
      and t.occurred_on <= ${asOf}
      and not exists (select 1 from wm_transactions r where r.reverses_id = t.id and r.status = 'posted')`;
  const incomeId = await incomeAccount(sql);
  const feeId = (await accountByPath(sql, 'personal', DEPOSIT_FEE_ACCOUNT)).id;
  let gross = new Decimal(0);
  let fees = new Decimal(0);
  for (const r of rows) {
    if (r.accountId === incomeId) gross = gross.minus(r.amount);
    else if (r.accountId === feeId) fees = fees.plus(r.amount);
  }
  const [w] = await sql<{ weighted: string }[]>`
    with days as (select generate_series(${d.openedOn}::date, (${end}::date - 1), interval '1 day')::date as day)
    select coalesce(sum((select coalesce(sum(p.amount), 0) from wm_postings p join wm_transactions t on t.id = p.transaction_id
                         where t.status = 'posted' and p.account_id = ${d.accountId} and t.occurred_on <= days.day)), 0)::text as weighted
    from days`;
  const averageBalance = dec(w?.weighted ?? '0').div(n);
  const net = gross.minus(fees);
  const annualNetRate = gross.isZero() || averageBalance.isZero() ? null : net.div(averageBalance).times(365).div(n);
  return { depositId, gross, feesAndTax: fees, net, days: n, averageBalance, annualNetRate };
}

/** Close a manual-interest deposit once its balance is zero. */
export async function closeManualDeposit(sql: Sql, input: { depositId: number; onDate: IsoDate }): Promise<void> {
  await inTransaction(sql, async (tx) => {
    const d = await manualDeposit(tx, input.depositId);
    if (d.closedOn) throw new LedgerError('invalid_input', `sổ ${d.name} đã đóng ngày ${d.closedOn}`);
    const [b] = await tx<{ total: string }[]>`
      select coalesce(sum(p.amount), 0)::text as total from wm_postings p join wm_transactions t on t.id = p.transaction_id
      where t.status = 'posted' and p.account_id = ${d.accountId}`;
    if (!dec(b?.total ?? '0').isZero()) throw new LedgerError('invalid_input', `sổ ${d.name} còn số dư, rút hết trước khi đóng`);
    if (input.onDate < d.openedOn) throw new LedgerError('invalid_input', 'ngày đóng sổ trước ngày gửi');
    const [last] = await tx<{ on: string | null }[]>`
      select to_char(max(t.occurred_on), 'YYYY-MM-DD') as "on" from wm_postings p join wm_transactions t on t.id = p.transaction_id
      where t.status = 'posted' and p.account_id = ${d.accountId}`;
    if (last?.on && input.onDate < last.on) throw new LedgerError('invalid_input', `ngày đóng sổ trước giao dịch cuối của sổ (${last.on})`);
    const kind = d.maturesOn && input.onDate >= d.maturesOn ? 'matured' : 'early';
    await tx`update wm_deposits set closed_on = ${input.onDate}, close_kind = ${kind} where id = ${d.id}`;
  });
}
