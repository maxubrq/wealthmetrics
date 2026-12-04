/**
 * Money lent out (SPEC "Cho vay"): an asset, never spending. Terms in wm_loans, the repayment
 * schedule in wm_loan_installments (append-only; a reschedule writes a new version), the principal
 * in a leaf under "Tài sản:Cho vay". Interest is recorded when it is received (cash basis).
 *
 * Entries that belong to a loan carry an idempotency key "loan:<id>:…" (or come from an inbox
 * proposal whose schedule_key starts with it), which is how collected interest and the provision
 * held for one loan are found again.
 */
import type { Sql, Tx } from '@/src/db/client';
import { accountByPath, createAccount } from './accounts';
import { addDays, addMonths, days, type DayCount, yearFraction } from './accrual';
import { LedgerError } from './errors';
import { insertScheduled } from './inbox/scheduled';
import { lockInbox, type ProposalLine } from './inbox/store';
import { Decimal, dec, toDb } from './money';
import { inTransaction, insertTransaction, type PostingInput } from './transactions';
import type { IsoDate } from './types';

export const LOANS_PARENT = 'Tài sản:Cho vay';
export const PROVISION_ACCOUNT = 'Tài sản:Cho vay:Dự phòng';
export const LOAN_INCOME = 'Thu nhập:Lãi cho vay';
export const PROVISION_EXPENSE = 'Chi phí:Dự phòng nợ khó đòi';
export const WRITE_BACK_INCOME = 'Thu nhập:Hoàn nhập dự phòng';

export type Repayment = 'bullet' | 'equal_principal' | 'annuity' | 'custom';

export interface Installment {
  seq: number;
  dueOn: IsoDate;
  principal: Decimal;
  interest: Decimal;
}

export interface ScheduleTerms {
  principal: Decimal;
  rate: Decimal;
  dayCount: DayCount;
  disbursedOn: IsoDate;
  repayment: Exclude<Repayment, 'custom'>;
  /** Number of instalments (bullet: 1). */
  count: number;
  /** Months between instalments (bullet: the whole term). */
  periodMonths: number;
  decimals: number;
}

/**
 * The repayment schedule (pure). Bullet: everything at the end, interest by day count. Equal
 * principal: principal / n each time (the last takes the rounding), interest on what is still out
 * by day count. Annuity: equal payments at the periodic rate rate × months / 12, the last
 * instalment clears what is left.
 */
export function buildSchedule(t: ScheduleTerms): Installment[] {
  const n = t.repayment === 'bullet' ? 1 : t.count;
  if (!(n >= 1 && n <= 600) || !(t.periodMonths >= 1)) throw new LedgerError('invalid_input', 'số kỳ và số tháng mỗi kỳ phải lớn hơn 0');
  const due = (k: number) => addMonths(t.disbursedOn, k * t.periodMonths);
  const round = (x: Decimal) => x.toDecimalPlaces(t.decimals);
  const out: Installment[] = [];
  let left = t.principal;
  if (t.repayment === 'annuity') {
    const r = t.rate.times(t.periodMonths).div(12);
    const payment = r.isZero() ? round(t.principal.div(n)) : round(t.principal.times(r).div(new Decimal(1).minus(r.plus(1).pow(-n))));
    for (let k = 1; k <= n; k++) {
      const interest = round(left.times(r));
      const principal = k === n ? left : Decimal.min(left, payment.minus(interest));
      out.push({ seq: k, dueOn: due(k), principal, interest });
      left = left.minus(principal);
    }
    return out;
  }
  const each = round(t.principal.div(n));
  for (let k = 1; k <= n; k++) {
    const interest = round(left.times(t.rate).times(yearFraction(t.dayCount, due(k - 1), due(k))));
    const principal = k === n ? left : each;
    out.push({ seq: k, dueOn: due(k), principal, interest });
    left = left.minus(principal);
  }
  return out;
}

export interface Loan {
  id: number;
  accountId: number;
  name: string;
  bookId: number;
  counterparty: string;
  principal: Decimal;
  currency: string;
  decimals: number;
  rate: Decimal;
  dayCount: DayCount;
  disbursedOn: IsoDate;
  repayment: Repayment;
  collateral: string | null;
  note: string | null;
  attachments: string[];
  closedOn: IsoDate | null;
}

type Row = Omit<Loan, 'principal' | 'rate'> & { principal: string; rate: string };

const COLUMNS = (sql: Tx) => sql`
  l.id, l.account_id as "accountId", a.name, a.book_id as "bookId", l.counterparty, l.principal::text as principal,
  l.currency, c.decimals, l.rate::text as rate, l.day_count as "dayCount", l.disbursed_on::text as "disbursedOn",
  l.repayment, l.collateral, l.note, l.attachments, l.closed_on::text as "closedOn"`;

const toLoan = (r: Row): Loan => ({ ...r, principal: dec(r.principal), rate: dec(r.rate) });

export async function listLoans(sql: Tx, opts: { open?: boolean } = {}): Promise<Loan[]> {
  const rows = await sql<Row[]>`
    select ${COLUMNS(sql)} from wm_loans l join wm_accounts a on a.id = l.account_id join wm_commodities c on c.code = l.currency
    ${opts.open ? sql`where l.closed_on is null` : sql``} order by l.disbursed_on, l.id`;
  return rows.map(toLoan);
}

export async function getLoan(sql: Tx, id: number): Promise<Loan> {
  const [r] = await sql<Row[]>`
    select ${COLUMNS(sql)} from wm_loans l join wm_accounts a on a.id = l.account_id join wm_commodities c on c.code = l.currency
    where l.id = ${id}`;
  if (!r) throw new LedgerError('not_found', `không có khoản cho vay #${id}`);
  return toLoan(r);
}

/** The current schedule (highest version). */
export async function installmentsOf(sql: Tx, loanId: number): Promise<Installment[]> {
  const rows = await sql<{ seq: number; dueOn: string; principal: string; interest: string }[]>`
    select seq, due_on::text as "dueOn", principal::text as principal, interest::text as interest
    from wm_loan_installments
    where loan_id = ${loanId} and version = (select max(version) from wm_loan_installments where loan_id = ${loanId})
    order by seq`;
  return rows.map((r) => ({ seq: r.seq, dueOn: r.dueOn, principal: dec(r.principal), interest: dec(r.interest) }));
}

async function writeInstallments(tx: Tx, loanId: number, list: Installment[]): Promise<number> {
  const [v] = await tx<{ v: number }[]>`select coalesce(max(version), 0) + 1 as v from wm_loan_installments where loan_id = ${loanId}`;
  const version = v?.v ?? 1;
  for (const i of list) {
    await tx`insert into wm_loan_installments (loan_id, version, seq, due_on, principal, interest)
             values (${loanId}, ${version}, ${i.seq}, ${i.dueOn}, ${toDb(i.principal)}, ${toDb(i.interest)})`;
  }
  return version;
}

function checkCustom(list: Installment[], principal: Decimal, decimals: number, after: IsoDate): void {
  if (list.length === 0) throw new LedgerError('invalid_input', 'lịch trả trống');
  const sum = list.reduce((t, i) => t.plus(i.principal), new Decimal(0));
  if (!sum.eq(principal)) throw new LedgerError('invalid_input', `tổng gốc trong lịch (${sum.toFixed()}) khác số còn phải thu (${principal.toFixed()})`);
  let prev = after;
  for (const i of list) {
    if (i.dueOn <= prev) throw new LedgerError('invalid_input', 'ngày đến hạn phải tăng dần và sau ngày giải ngân');
    if (i.principal.isNegative() || i.interest.isNegative()) throw new LedgerError('invalid_input', 'gốc và lãi mỗi kỳ không âm');
    if (i.principal.decimalPlaces() > decimals || i.interest.decimalPlaces() > decimals) throw new LedgerError('invalid_input', `số tiền quá ${decimals} chữ số thập phân`);
    prev = i.dueOn;
  }
}

export interface NewLoan {
  counterparty: string;
  currency: string;
  principal: Decimal;
  /** Annual rate as a fraction; 0 for an interest-free loan. */
  rate?: Decimal;
  dayCount?: DayCount;
  disbursedOn: IsoDate;
  repayment: Repayment;
  /** Generated schedules: number of instalments and months between them. */
  count?: number;
  periodMonths?: number;
  /** repayment 'custom': the instalments as agreed. */
  installments?: Omit<Installment, 'seq'>[];
  collateral?: string | null;
  note?: string | null;
  /** Where the money left from: an account, or already lent before the ledger began ('opening'). */
  from: { accountId: number } | 'opening';
}

/** Lend: the borrower's leaf, the terms, the schedule, and the disbursement (net worth unchanged). */
export async function createLoan(sql: Sql, input: NewLoan): Promise<{ loanId: number; accountId: number; transactionId: number }> {
  return inTransaction(sql, async (tx) => {
    const name = input.counterparty.trim();
    if (!name) throw new LedgerError('invalid_input', 'thiếu tên người vay');
    if (input.principal.lte(0)) throw new LedgerError('invalid_input', 'số tiền cho vay phải lớn hơn 0');
    const rate = input.rate ?? new Decimal(0);
    if (rate.lt(0) || rate.gte(1)) throw new LedgerError('invalid_input', 'lãi suất là tỷ lệ năm, ví dụ 0,1 cho 10 %/năm');
    const [cur] = await tx<{ decimals: number; kind: string }[]>`select decimals, kind from wm_commodities where code = ${input.currency}`;
    if (cur?.kind !== 'fiat') throw new LedgerError('invalid_input', `${input.currency} không phải tiền tệ`);
    const dayCount = input.dayCount ?? 'act365';

    let schedule: Installment[];
    if (input.repayment === 'custom') {
      const list = (input.installments ?? []).map((i, k) => ({ ...i, seq: k + 1 }));
      checkCustom(list, input.principal, cur.decimals, input.disbursedOn);
      schedule = list;
    } else {
      schedule = buildSchedule({
        principal: input.principal, rate, dayCount, disbursedOn: input.disbursedOn, repayment: input.repayment,
        count: input.count ?? 1, periodMonths: input.periodMonths ?? 1, decimals: cur.decimals,
      });
    }

    const parent = await accountByPath(tx, 'personal', LOANS_PARENT);
    const account = await createAccount(tx, { parentId: parent.id, name, subtype: 'loan', currency: input.currency, openedOn: input.disbursedOn });
    const [row] = await tx<{ id: number }[]>`
      insert into wm_loans (account_id, counterparty, principal, currency, rate, day_count, disbursed_on, repayment, collateral, note)
      values (${account.id}, ${name}, ${toDb(input.principal)}, ${input.currency}, ${rate.toFixed()}, ${dayCount},
              ${input.disbursedOn}, ${input.repayment}, ${input.collateral ?? null}, ${input.note ?? null})
      returning id`;
    if (!row) throw new Error('loan insert returned nothing');
    await writeInstallments(tx, row.id, schedule);
    const from = input.from === 'opening' ? (await accountByPath(tx, 'personal', 'Vốn chủ:Số dư đầu kỳ')).id : input.from.accountId;
    const t = await insertTransaction(tx, {
      occurredOn: input.disbursedOn,
      description: `Cho ${name} vay`,
      source: input.from === 'opening' ? 'opening' : 'loan',
      idempotencyKey: `loan:${row.id}:disburse`,
      postings: [
        { accountId: account.id, amount: input.principal, commodity: input.currency },
        { accountId: from, amount: input.principal.neg(), commodity: input.currency },
      ],
    });
    return { loanId: row.id, accountId: account.id, transactionId: t.id };
  });
}

/** A new schedule for what is still owed (append-only: the old version stays). */
export async function rescheduleLoan(sql: Sql, loanId: number, installments: Omit<Installment, 'seq'>[], asOf: IsoDate): Promise<number> {
  return inTransaction(sql, async (tx) => {
    const loan = await getLoan(tx, loanId);
    if (loan.closedOn) throw new LedgerError('invalid_input', 'khoản vay đã đóng');
    const s = await loanStatus(tx, loan, asOf);
    const list = installments.map((i, k) => ({ ...i, seq: k + 1 }));
    checkCustom(list, s.outstanding, loan.decimals, asOf);
    // Keep what was already collected as the first lines of the new version, so cumulative status still holds.
    const paid: Installment[] = [];
    if (s.collectedPrincipal.gt(0) || s.collectedInterest.gt(0)) {
      paid.push({ seq: 1, dueOn: asOf, principal: s.collectedPrincipal, interest: s.collectedInterest });
    }
    const all = [...paid, ...list].map((i, k) => ({ ...i, seq: k + 1 }));
    await tx`update wm_proposals set status = 'skipped' where status = 'pending' and schedule_key like ${`loan:${loanId}:%`}`;
    return writeInstallments(tx, loanId, all);
  });
}

/** Transactions that belong to a loan, not reversed. */
const LOAN_TXNS = (sql: Tx, loan: Loan) => sql`
  select t.id from wm_transactions t
  where t.status = 'posted'
    and not exists (select 1 from wm_transactions rv where rv.reverses_id = t.id and rv.status = 'posted')
    and t.reverses_id is null
    and (t.idempotency_key like ${`loan:${loan.id}:%`}
         or t.id in (select transaction_id from wm_proposals where schedule_key like ${`loan:${loan.id}:%`} and transaction_id is not null)
         or exists (select 1 from wm_postings p where p.transaction_id = t.id and p.account_id = ${loan.accountId}))`;

export interface LoanStatus {
  outstanding: Decimal;
  collectedPrincipal: Decimal;
  collectedInterest: Decimal;
  /** Provision held against this loan. */
  provision: Decimal;
  next: Installment | null;
  /** Days past the due date of the first instalment not covered by what was collected; 0 when on time. */
  lateDays: number;
  lateSince: IsoDate | null;
}

/**
 * Status as of a day (computed, not stored). Collected amounts count cumulatively, principal
 * first then interest: instalment k is covered when everything collected reaches the schedule's
 * running total through k.
 */
export async function loanStatus(sql: Tx, loan: Loan, asOf: IsoDate): Promise<LoanStatus> {
  const income = await accountId(sql, LOAN_INCOME);
  const provision = await accountId(sql, PROVISION_ACCOUNT);
  const [r] = await sql<{ out: string; principal: string; interest: string; provision: string }[]>`
    with lt as (${LOAN_TXNS(sql, loan)})
    select
      (select coalesce(sum(p.amount), 0) from wm_postings p join wm_transactions t on t.id = p.transaction_id
        where t.status = 'posted' and p.account_id = ${loan.accountId} and t.occurred_on <= ${asOf})::text as out,
      (select coalesce(-sum(p.amount) filter (where p.amount < 0), 0) from wm_postings p join wm_transactions t on t.id = p.transaction_id
        where p.transaction_id in (select id from lt) and p.account_id = ${loan.accountId} and t.occurred_on <= ${asOf}
          and t.idempotency_key is distinct from ${`loan:${loan.id}:writeoff`})::text as principal,
      (select coalesce(-sum(p.amount), 0) from wm_postings p join wm_transactions t on t.id = p.transaction_id
        join wm_accounts a on a.id = p.account_id
        where p.transaction_id in (select id from lt) and t.occurred_on <= ${asOf}
          and a.id = ${income})::text as interest,
      (select coalesce(-sum(p.amount), 0) from wm_postings p join wm_transactions t on t.id = p.transaction_id
        join wm_accounts a on a.id = p.account_id
        where p.transaction_id in (select id from lt) and t.occurred_on <= ${asOf}
          and a.id = ${provision})::text as provision`;
  const collectedPrincipal = dec(r?.principal ?? '0');
  const collectedInterest = dec(r?.interest ?? '0');
  const schedule = await installmentsOf(sql, loan.id);
  const collected = collectedPrincipal.plus(collectedInterest);
  let running = new Decimal(0);
  let next: Installment | null = null;
  let lateSince: IsoDate | null = null;
  const open = !(loan.closedOn && loan.closedOn <= asOf);
  for (const i of schedule) {
    running = running.plus(i.principal).plus(i.interest);
    if (collected.gte(running)) continue;
    next ??= i;
    if (open && i.dueOn < asOf && !lateSince) lateSince = i.dueOn;
  }
  return {
    outstanding: dec(r?.out ?? '0'),
    collectedPrincipal,
    collectedInterest,
    provision: dec(r?.provision ?? '0'),
    next: open ? next : null,
    lateDays: lateSince ? days(lateSince, asOf) : 0,
    lateSince,
  };
}

/** The bank account the money left from: where repayments are expected back. */
async function returnAccount(tx: Tx, loan: Loan): Promise<number | null> {
  const [r] = await tx<{ id: number }[]>`
    select p.account_id as id from wm_transactions t join wm_postings p on p.transaction_id = t.id
    join wm_accounts a on a.id = p.account_id and a.type = 'asset'
    where t.idempotency_key = ${`loan:${loan.id}:disburse`} and p.amount < 0 limit 1`;
  return r?.id ?? null;
}

const accountId = async (tx: Tx, path: string) => (await accountByPath(tx, 'personal', path)).id;

export interface Collection {
  loanId: number;
  cashAccountId: number;
  onDate: IsoDate;
  principal: Decimal;
  interest?: Decimal;
  key?: string;
}

/**
 * Money back from the borrower: Bank + / loan − principal / Lãi cho vay − interest. Recovering more
 * principal than a provision allows for is fine: write the provision back separately. Closes the
 * loan when nothing is owed any more.
 */
export async function collectLoan(sql: Sql, input: Collection): Promise<{ transactionId: number; closed: boolean }> {
  return inTransaction(sql, async (tx) => {
    const loan = await getLoan(tx, input.loanId);
    if (loan.closedOn) throw new LedgerError('invalid_input', 'khoản vay đã đóng');
    const interest = input.interest ?? new Decimal(0);
    if (input.principal.isNegative() || interest.isNegative() || input.principal.plus(interest).isZero()) {
      throw new LedgerError('invalid_input', 'số gốc và lãi thu được không âm và không cùng bằng 0');
    }
    const s = await loanStatus(tx, loan, input.onDate);
    if (input.principal.gt(s.outstanding)) throw new LedgerError('invalid_input', `gốc còn phải thu chỉ ${s.outstanding.toFixed()}`);
    const postings: PostingInput[] = [{ accountId: input.cashAccountId, amount: input.principal.plus(interest), commodity: loan.currency }];
    if (!input.principal.isZero()) postings.push({ accountId: loan.accountId, amount: input.principal.neg(), commodity: loan.currency });
    if (!interest.isZero()) postings.push({ accountId: await accountId(tx, LOAN_INCOME), amount: interest.neg(), commodity: loan.currency });
    const [n] = await tx<{ n: number }[]>`select count(*)::int as n from wm_transactions where idempotency_key like ${`loan:${loan.id}:collect:%`}`;
    const t = await insertTransaction(tx, {
      bookId: loan.bookId,
      occurredOn: input.onDate,
      description: `${loan.counterparty} trả nợ`,
      source: 'loan',
      idempotencyKey: input.key ? `loan:${loan.id}:collect:${input.key}` : `loan:${loan.id}:collect:${(n?.n ?? 0) + 1}`,
      postings,
    });
    const closed = await closeIfSettled(tx, loan, input.onDate);
    return { transactionId: t.id, closed };
  });
}

async function closeIfSettled(tx: Tx, loan: Loan, on: IsoDate): Promise<boolean> {
  const s = await loanStatus(tx, loan, '9999-12-31');
  if (!s.outstanding.isZero()) return false;
  // What is still provided for goes back to income.
  if (s.provision.gt(0)) await provisionEntry(tx, loan, on, s.provision.neg(), 'writeback-close');
  await tx`update wm_loans set closed_on = ${on} where id = ${loan.id} and closed_on is null`;
  await tx`update wm_proposals set status = 'skipped' where status = 'pending' and schedule_key like ${`loan:${loan.id}:%`}`;
  return true;
}

/** amount > 0 sets aside (expense), amount < 0 writes back (income). */
async function provisionEntry(tx: Tx, loan: Loan, on: IsoDate, amount: Decimal, tag: string): Promise<number> {
  const provision = await accountByPath(tx, 'personal', PROVISION_ACCOUNT);
  if (provision.currency !== loan.currency) throw new LedgerError('invalid_input', `dự phòng chỉ ghi bằng ${provision.currency ?? '?'}`);
  const other = await accountId(tx, amount.gt(0) ? PROVISION_EXPENSE : WRITE_BACK_INCOME);
  const [n] = await tx<{ n: number }[]>`select count(*)::int as n from wm_transactions where idempotency_key like ${`loan:${loan.id}:${tag}:%`}`;
  const t = await insertTransaction(tx, {
    bookId: loan.bookId,
    occurredOn: on,
    description: amount.gt(0) ? `Dự phòng khoản vay ${loan.counterparty}` : `Hoàn nhập dự phòng ${loan.counterparty}`,
    source: 'loan',
    idempotencyKey: `loan:${loan.id}:${tag}:${(n?.n ?? 0) + 1}`,
    postings: [
      { accountId: other, amount, commodity: loan.currency },
      { accountId: provision.id, amount: amount.neg(), commodity: loan.currency },
    ],
  });
  return t.id;
}

/** Doubtful: set aside part or all of what is owed (net worth falls). */
export async function provisionLoan(sql: Sql, input: { loanId: number; onDate: IsoDate; amount: Decimal }): Promise<{ transactionId: number }> {
  return inTransaction(sql, async (tx) => {
    const loan = await getLoan(tx, input.loanId);
    if (loan.closedOn) throw new LedgerError('invalid_input', 'khoản vay đã đóng');
    const s = await loanStatus(tx, loan, input.onDate);
    if (input.amount.lte(0) || input.amount.plus(s.provision).gt(s.outstanding)) {
      throw new LedgerError('invalid_input', `dự phòng phải lớn hơn 0 và tổng không vượt gốc còn phải thu (${s.outstanding.toFixed()})`);
    }
    return { transactionId: await provisionEntry(tx, loan, input.onDate, input.amount, 'provision') };
  });
}

/** Write a provision back when the money turns out to be recoverable; earlier periods stay as they were. */
export async function writeBackProvision(sql: Sql, input: { loanId: number; onDate: IsoDate; amount: Decimal }): Promise<{ transactionId: number }> {
  return inTransaction(sql, async (tx) => {
    const loan = await getLoan(tx, input.loanId);
    const s = await loanStatus(tx, loan, input.onDate);
    if (input.amount.lte(0) || input.amount.gt(s.provision)) throw new LedgerError('invalid_input', `chỉ hoàn nhập được tối đa ${s.provision.toFixed()}`);
    return { transactionId: await provisionEntry(tx, loan, input.onDate, input.amount.neg(), 'writeback') };
  });
}

/**
 * Write off what is still owed: the provision covers what it can, the rest is an expense; any
 * provision beyond what was owed goes back to income. The loan closes.
 */
export async function writeOffLoan(sql: Sql, input: { loanId: number; onDate: IsoDate }): Promise<{ transactionId: number }> {
  return inTransaction(sql, async (tx) => {
    const loan = await getLoan(tx, input.loanId);
    if (loan.closedOn) throw new LedgerError('invalid_input', 'khoản vay đã đóng');
    const s = await loanStatus(tx, loan, input.onDate);
    if (s.outstanding.lte(0)) throw new LedgerError('invalid_input', 'không còn gốc phải thu');
    const used = Decimal.min(s.provision, s.outstanding);
    const provision = await accountByPath(tx, 'personal', PROVISION_ACCOUNT);
    const postings: PostingInput[] = [{ accountId: loan.accountId, amount: s.outstanding.neg(), commodity: loan.currency }];
    if (used.gt(0)) postings.push({ accountId: provision.id, amount: used, commodity: loan.currency });
    const rest = s.outstanding.minus(used);
    if (rest.gt(0)) postings.push({ accountId: await accountId(tx, PROVISION_EXPENSE), amount: rest, commodity: loan.currency });
    const t = await insertTransaction(tx, {
      bookId: loan.bookId,
      occurredOn: input.onDate,
      description: `Xoá nợ ${loan.counterparty}`,
      source: 'loan',
      idempotencyKey: `loan:${loan.id}:writeoff`,
      postings,
    });
    if (s.provision.gt(used)) await provisionEntry(tx, loan, input.onDate, s.provision.minus(used).neg(), 'writeback-close');
    await tx`update wm_loans set closed_on = ${input.onDate} where id = ${loan.id}`;
    await tx`update wm_proposals set status = 'skipped' where status = 'pending' and schedule_key like ${`loan:${loan.id}:%`}`;
    return { transactionId: t.id };
  });
}

/** Instalments due by `today + horizonDays` into the inbox, once per (loan, version, seq). */
export async function scheduleLoans(tx: Tx, today: IsoDate, horizonDays = 31): Promise<number> {
  await lockInbox(tx);
  const until = addDays(today, horizonDays);
  const income = await accountId(tx, LOAN_INCOME);
  let n = 0;
  for (const loan of await listLoans(tx, { open: true })) {
    const back = await returnAccount(tx, loan);
    if (!back) continue;
    const [v] = await tx<{ v: number }[]>`select max(version) as v from wm_loan_installments where loan_id = ${loan.id}`;
    for (const i of await installmentsOf(tx, loan.id)) {
      if (i.dueOn > until) break;
      if (i.dueOn < loan.disbursedOn) continue;
      const lines: ProposalLine[] = [{ accountId: back, amount: toDb(i.principal.plus(i.interest)), commodity: loan.currency, role: 'event', memo: 'tiền về' }];
      if (!i.principal.isZero()) lines.push({ accountId: loan.accountId, amount: toDb(i.principal.neg()), commodity: loan.currency, role: 'counter', memo: 'gốc' });
      if (!i.interest.isZero()) lines.push({ accountId: income, amount: toDb(i.interest.neg()), commodity: loan.currency, role: 'counter', memo: 'lãi' });
      if (lines.length < 2) continue;
      const key = `loan:${loan.id}:v${v?.v ?? 1}:${i.seq}`;
      const id = await insertScheduled(tx, {
        kind: 'schedule', bookId: loan.bookId, occurredOn: i.dueOn, dueOn: i.dueOn,
        description: `${loan.counterparty} trả kỳ ${i.seq}`, lines, scheduleKey: key,
      });
      if (id) n++;
    }
  }
  return n;
}

/** After an instalment proposal is approved: close the loan if nothing is owed any more. */
export async function afterLoanApproved(tx: Tx, key: string, on: IsoDate): Promise<void> {
  const m = /^loan:(\d+):/.exec(key);
  if (!m) return;
  const loan = await getLoan(tx, parseInt(m[1] ?? '0', 10));
  if (!loan.closedOn) await closeIfSettled(tx, loan, on);
}

/** Open loans with an instalment overdue as of `asOf` (for the warning strip). */
export async function lateLoans(sql: Tx, asOf: IsoDate): Promise<{ loan: Loan; status: LoanStatus }[]> {
  const out: { loan: Loan; status: LoanStatus }[] = [];
  for (const loan of await listLoans(sql, { open: true })) {
    const status = await loanStatus(sql, loan, asOf);
    if (status.lateDays > 0) out.push({ loan, status });
  }
  return out;
}

/** Edit what may change on a loan: note, collateral, attachments. */
export async function updateLoan(sql: Tx, id: number, edit: { note?: string | null; collateral?: string | null; attachments?: string[] }): Promise<void> {
  const loan = await getLoan(sql, id);
  await sql`
    update wm_loans set note = ${edit.note === undefined ? loan.note : edit.note},
           collateral = ${edit.collateral === undefined ? loan.collateral : edit.collateral},
           attachments = ${edit.attachments ?? loan.attachments}
    where id = ${id}`;
}
