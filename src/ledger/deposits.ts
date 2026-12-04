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
import { inTransaction, insertTransaction, type PostingInput } from './transactions';
import type { IsoDate } from './types';

export const DEPOSIT_INCOME = 'Thu nhập:Lãi tiền gửi';
export const DEPOSITS_PARENT = 'Tài sản:Tiền gửi có kỳ hạn';
export const RECEIVABLE_PARENT = 'Tài sản:Phải thu lãi';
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
  maturesOn: IsoDate;
  interestMode: 'at_maturity' | 'periodic';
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
    order by d.matures_on, d.id`;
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
  periods(d.openedOn, d.maturesOn, d.interestMode === 'periodic' ? d.periodMonths : null);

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
  /** Annual rate as a fraction (0.06 = 6 %/năm). */
  rate: Decimal;
  dayCount?: DayCount;
  openedOn: IsoDate;
  /** Either the maturity date or the term in months. */
  maturesOn?: IsoDate;
  termMonths?: number;
  interestMode?: 'at_maturity' | 'periodic';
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
    const maturesOn = input.maturesOn ?? (input.termMonths ? addMonths(input.openedOn, input.termMonths) : null);
    if (!maturesOn || maturesOn <= input.openedOn) throw new LedgerError('invalid_input', 'thiếu kỳ hạn hoặc ngày đáo hạn không sau ngày gửi');
    if (input.principal.lte(0)) throw new LedgerError('invalid_input', 'số tiền gửi phải lớn hơn 0');
    if (input.rate.lt(0) || input.rate.gte(1)) throw new LedgerError('invalid_input', 'lãi suất là tỷ lệ năm, ví dụ 0,06 cho 6 %/năm');
    const mode = input.interestMode ?? 'at_maturity';
    if (mode === 'periodic' && !(input.periodMonths && input.periodMonths > 0)) throw new LedgerError('invalid_input', 'trả lãi định kỳ cần số tháng mỗi kỳ');

    const parent = await accountByPath(tx, 'personal', DEPOSITS_PARENT);
    const recvParent = await accountByPath(tx, 'personal', RECEIVABLE_PARENT);
    const account = await createAccount(tx, { parentId: parent.id, name: input.name, subtype: 'deposit', currency: input.currency, institution: input.institution ?? null, openedOn: input.openedOn });
    const receivable = await createAccount(tx, { parentId: recvParent.id, name: input.name, subtype: 'receivable', currency: input.currency, institution: input.institution ?? null });

    const [row] = await tx<{ id: number }[]>`
      insert into wm_deposits (account_id, receivable_account_id, payout_account_id, principal, currency, rate, day_count,
                               opened_on, matures_on, interest_mode, period_months, rollover, early_rate)
      values (${account.id}, ${receivable.id}, ${input.payoutAccountId}, ${toDb(input.principal)}, ${input.currency},
              ${input.rate.toFixed()}, ${input.dayCount ?? 'act365'}, ${input.openedOn}, ${maturesOn}, ${mode},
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
function settlement(d: Deposit, p: Period): { total: Decimal; booked: Decimal; rest: Decimal } {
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
    if (input.onDate <= d.openedOn || input.onDate >= d.maturesOn) throw new LedgerError('invalid_input', 'ngày tất toán trước hạn phải nằm trong kỳ hạn');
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

