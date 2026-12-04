/**
 * Recurring payments (SPEC "Khoản định kỳ"): when one falls due a proposal appears in the inbox.
 * A statement line on the same account, same amount, within ±3 days of the due date backs that
 * proposal instead of creating a second one, whichever arrives first.
 */
import type { Sql, Tx } from '@/src/db/client';
import { LedgerError } from '../errors';
import { dec, toDb, type Decimal } from '../money';
import { inTransaction } from '../transactions';
import type { IsoDate } from '../types';
import { insertProposal, mergeInto } from './process';
import { approveInTx } from './proposals';
import { dueDates, type Freq, nextDueAfter } from './recurrence';
import { lockInbox, type ProposalLine, type ProposalStatus } from './store';
import { TRANSFER_WINDOW_DAYS } from './transfer';

export interface RecurringRule {
  id: number;
  name: string;
  accountId: number;
  counterAccountId: number;
  /** Signed from `accountId`'s side: a 299.000 subscription paid from the bank is −299000. */
  amount: string;
  commodity: string;
  freq: Freq;
  interval: number;
  startOn: IsoDate;
  endOn: IsoDate | null;
  nextOn: IsoDate;
  autoPost: boolean;
  enabled: boolean;
}

export interface NewRecurringRule {
  name: string;
  accountId: number;
  counterAccountId: number;
  amount: Decimal;
  freq: Freq;
  interval?: number;
  startOn: IsoDate;
  endOn?: IsoDate | null;
  autoPost?: boolean;
}

export async function createRecurringRule(sql: Sql, input: NewRecurringRule): Promise<number> {
  return inTransaction(sql, async (tx) => {
    const name = input.name.trim();
    if (!name) throw new LedgerError('invalid_input', 'thiếu tên khoản định kỳ');
    if (input.amount.isZero()) throw new LedgerError('invalid_input', 'số tiền bằng 0');
    const accs = await tx<{ id: number; bookId: number; currency: string | null; isPlaceholder: boolean }[]>`
      select id, book_id as "bookId", currency, is_placeholder as "isPlaceholder"
      from wm_accounts where id in ${tx([input.accountId, input.counterAccountId])}`;
    const acc = accs.find((a) => a.id === input.accountId);
    const counter = accs.find((a) => a.id === input.counterAccountId);
    if (!acc || !counter) throw new LedgerError('not_found', 'không có tài khoản');
    if (acc.isPlaceholder || counter.isPlaceholder) throw new LedgerError('invalid_input', 'chọn tài khoản lá');
    if (acc.bookId !== counter.bookId) throw new LedgerError('invalid_input', 'hai tài khoản phải cùng sổ');
    if (!acc.currency) throw new LedgerError('invalid_input', 'tài khoản trả tiền chưa đặt loại tiền');
    if (input.endOn && input.endOn < input.startOn) throw new LedgerError('invalid_input', 'ngày kết thúc trước ngày bắt đầu');
    const [row] = await tx<{ id: number }[]>`
      insert into wm_recurring_rules (name, account_id, counter_account_id, amount, commodity, freq, interval,
                                      start_on, end_on, next_on, auto_post)
      values (${name}, ${input.accountId}, ${input.counterAccountId}, ${toDb(input.amount)}, ${acc.currency},
              ${input.freq}, ${input.interval ?? 1}, ${input.startOn}, ${input.endOn ?? null}, ${input.startOn},
              ${input.autoPost ?? false})
      returning id`;
    if (!row) throw new Error('recurring insert returned nothing');
    return row.id;
  });
}

const RULE_COLUMNS = (sql: Tx) => sql`
  id, name, account_id as "accountId", counter_account_id as "counterAccountId", trim_scale(amount)::text as amount, commodity,
  freq, interval, start_on as "startOn", end_on as "endOn", next_on as "nextOn", auto_post as "autoPost", enabled`;

export async function listRecurringRules(sql: Tx): Promise<RecurringRule[]> {
  return sql<RecurringRule[]>`select ${RULE_COLUMNS(sql)} from wm_recurring_rules order by enabled desc, next_on, id`;
}

export async function setRecurringEnabled(sql: Sql, id: number, enabled: boolean): Promise<void> {
  const r = await sql`update wm_recurring_rules set enabled = ${enabled} where id = ${id}`;
  if (r.count === 0) throw new LedgerError('not_found', `không có khoản định kỳ #${id}`);
}

function ruleLines(rule: RecurringRule): ProposalLine[] {
  return [
    { accountId: rule.accountId, amount: rule.amount, commodity: rule.commodity, role: 'event' },
    { accountId: rule.counterAccountId, amount: toDb(dec(rule.amount).neg()), commodity: rule.commodity, role: 'counter' },
  ];
}

/**
 * Create the proposals of every due date up to `today` (the cron route calls this daily; running
 * it twice creates nothing new). Returns how many due dates were handled.
 */
export async function runRecurring(sql: Sql, today: IsoDate): Promise<{ created: number; matched: number; posted: number }> {
  return inTransaction(sql, async (tx) => {
    await lockInbox(tx);
    const rules = await tx<RecurringRule[]>`
      select ${RULE_COLUMNS(tx)} from wm_recurring_rules where enabled and next_on <= ${today} order by id for update`;
    let created = 0;
    let matched = 0;
    let posted = 0;
    for (const rule of rules) {
      const dues = dueDates(rule, rule.nextOn, today);
      const [acc] = await tx<{ bookId: number }[]>`select book_id as "bookId" from wm_accounts where id = ${rule.accountId}`;
      if (!acc) continue;
      for (const due of dues) {
        const r = await recurringDue(tx, rule, due, acc.bookId);
        if (r === 'exists') continue;
        created++;
        if (r === 'matched') matched++;
        if (r === 'posted') posted++;
      }
      await tx`update wm_recurring_rules set next_on = ${nextDueAfter(rule, today)} where id = ${rule.id}`;
    }
    return { created, matched, posted };
  });
}

async function recurringDue(tx: Tx, rule: RecurringRule, due: IsoDate, bookId: number): Promise<'exists' | 'matched' | 'pending' | 'posted'> {
  const [done] = await tx`select 1 from wm_proposals where recurring_rule_id = ${rule.id} and due_on = ${due}`;
  if (done) return 'exists';

  // A statement line already imported for this payment, not yet tied to a recurring proposal.
  const [seen] = await tx<{ rawEventId: number; occurredOn: IsoDate; proposalId: number; status: ProposalStatus; counter: number | null }[]>`
    select r.id as "rawEventId", r.occurred_on as "occurredOn", p.id as "proposalId", p.status,
           (select (x ->> 'accountId')::bigint from jsonb_array_elements(p.postings) x where x ->> 'role' = 'counter' limit 1) as counter
    from wm_raw_events r
    join wm_proposal_events pe on pe.raw_event_id = r.id and pe.active
    join wm_proposals p on p.id = pe.proposal_id
    where r.account_id = ${rule.accountId} and r.amount = ${rule.amount}::numeric and r.commodity = ${rule.commodity}
      and abs(r.occurred_on - ${due}::date) <= ${TRANSFER_WINDOW_DAYS}
      and p.kind = 'single' and p.status in ('pending', 'approved')
      and not exists (select 1 from wm_transactions rv where rv.reverses_id = p.transaction_id)
      and not exists (select 1 from wm_proposals q where q.recurring_rule_id is not null and q.merged_into = p.id)
    order by abs(r.occurred_on - ${due}::date), r.occurred_on, r.id
    limit 1`;

  const base = {
    kind: 'recurring' as const,
    bookId,
    description: rule.name,
    lines: ruleLines(rule),
    recurringRuleId: rule.id,
    dueOn: due,
  };
  if (seen && seen.status === 'approved') {
    // Already in the ledger from the statement: record that this due date is covered.
    await insertProposal(tx, { ...base, occurredOn: seen.occurredOn, status: 'merged', mergedInto: seen.proposalId }, []);
    return 'matched';
  }
  if (seen && (seen.counter === null || seen.counter === rule.counterAccountId)) {
    const id = await insertProposal(tx, { ...base, occurredOn: seen.occurredOn }, []);
    await mergeInto(tx, seen.proposalId, id, seen.rawEventId);
    return 'matched';
  }
  const id = await insertProposal(tx, { ...base, occurredOn: due }, []);
  if (rule.autoPost) {
    await approveInTx(tx, id);
    return 'posted';
  }
  return 'pending';
}
