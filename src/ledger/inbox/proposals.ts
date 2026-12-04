/** The review inbox: approve, edit, skip proposals; match rules and "next time" learning. */
import type { Sql, Tx } from '@/src/db/client';
import { LedgerError } from '../errors';
import { dec } from '../money';
import { afterScheduleApproved } from '../schedules';
import { inTransaction, insertTransaction } from '../transactions';
import type { IsoDate } from '../types';
import { compilePattern, pickRule, type MatchRule } from './rules';
import {
  AccountIndex,
  json,
  loadRules,
  lockInbox,
  type ProposalKind,
  type ProposalLine,
  type ProposalStatus,
  RAW_EVENT_COLUMNS,
  type RawEvent,
} from './store';
import { suggestPattern } from './text';

export interface Proposal {
  id: number;
  kind: ProposalKind;
  status: ProposalStatus;
  bookId: number;
  occurredOn: IsoDate;
  description: string;
  postings: ProposalLine[];
  matchRuleId: number | null;
  recurringRuleId: number | null;
  dueOn: IsoDate | null;
  /** Scheduled events (interest date, maturity, loan instalment). */
  scheduleKey: string | null;
  transactionId: number | null;
  mergedInto: number | null;
  hint: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  /** Statement lines behind it (empty for a recurring payment not seen on a statement yet). */
  events: RawEvent[];
}

const PROPOSAL_COLUMNS = (sql: Tx) => sql`
  p.id, p.kind, p.status, p.book_id as "bookId", p.occurred_on as "occurredOn", p.description, p.postings,
  p.match_rule_id as "matchRuleId", p.recurring_rule_id as "recurringRuleId", p.due_on as "dueOn",
  p.schedule_key as "scheduleKey", p.transaction_id as "transactionId", p.merged_into as "mergedInto", p.hint, p.created_at as "createdAt",
  p.decided_at as "decidedAt",
  coalesce((select json_agg(e order by e."occurredOn", e.id) from (
     select ${RAW_EVENT_COLUMNS(sql)} from wm_proposal_events pe join wm_raw_events r on r.id = pe.raw_event_id
     where pe.proposal_id = p.id and pe.active) e), '[]') as events`;

export async function listProposals(
  sql: Tx,
  opts: { status?: ProposalStatus | 'decided'; id?: number; limit?: number } = {},
): Promise<Proposal[]> {
  const where =
    opts.id !== undefined
      ? sql`where p.id = ${opts.id}`
      : opts.status === 'decided'
        ? sql`where p.status in ('approved', 'skipped')`
        : sql`where p.status = ${opts.status ?? 'pending'}`;
  return sql<Proposal[]>`
    select ${PROPOSAL_COLUMNS(sql)} from wm_proposals p ${where}
    order by ${opts.status === 'decided' ? sql`p.decided_at desc,` : sql``} p.occurred_on, p.id
    limit ${opts.limit ?? 500}`;
}

export async function getProposal(sql: Tx, id: number): Promise<Proposal> {
  const [p] = await listProposals(sql, { id });
  if (!p) throw new LedgerError('not_found', `không có đề xuất #${id}`);
  return p;
}

async function lockPending(tx: Tx, id: number): Promise<Proposal> {
  await tx`select id from wm_proposals where id = ${id} for update`;
  const p = await getProposal(tx, id);
  if (p.status !== 'pending') throw new LedgerError('invalid_input', `đề xuất #${id} đã ${STATUS_VI[p.status]}`);
  return p;
}

const STATUS_VI: Record<ProposalStatus, string> = {
  pending: 'chờ duyệt',
  approved: 'được duyệt',
  skipped: 'bị bỏ qua',
  merged: 'được ghép vào đề xuất khác',
};

export interface ProposalEdit {
  /** New counter account (single and recurring proposals). */
  counterAccountId?: number;
  description?: string;
}

async function applyEdit(tx: Tx, p: Proposal, edit: ProposalEdit): Promise<{ lines: ProposalLine[]; description: string }> {
  let lines = p.postings;
  if (edit.counterAccountId !== undefined) {
    const counters = lines.filter((l) => l.role === 'counter');
    if (counters.length === 0) throw new LedgerError('invalid_input', 'đề xuất này không có dòng đối ứng để đổi');
    const [acc] = await tx<{ bookId: number; isPlaceholder: boolean; type: string }[]>`
      select book_id as "bookId", is_placeholder as "isPlaceholder", type from wm_accounts where id = ${edit.counterAccountId}`;
    if (!acc) throw new LedgerError('not_found', `không có tài khoản ${edit.counterAccountId}`);
    if (acc.isPlaceholder) throw new LedgerError('invalid_input', 'chọn một tài khoản lá, không chọn tài khoản cha');
    if (acc.bookId !== p.bookId) throw new LedgerError('invalid_input', 'tài khoản đối ứng phải cùng sổ');
    lines = lines.map((l) => (l.role === 'counter' ? { ...l, accountId: edit.counterAccountId ?? null } : l));
  }
  const description = edit.description?.trim() || p.description;
  return { lines, description };
}

/** Post a pending proposal inside an open transaction; returns the new entry's id. */
export async function approveInTx(tx: Tx, id: number, edit: ProposalEdit = {}): Promise<number> {
  const p = await lockPending(tx, id);
  const { lines, description } = await applyEdit(tx, p, edit);
  if (lines.some((l) => l.accountId === null)) {
    throw new LedgerError('invalid_input', 'chưa chọn tài khoản cho mọi dòng');
  }
  const { id: transactionId } = await insertTransaction(tx, {
    bookId: p.bookId,
    occurredOn: p.occurredOn,
    description,
    source: 'inbox',
    idempotencyKey: `proposal:${p.id}`,
    postings: lines.map((l) => ({ accountId: l.accountId ?? 0, amount: dec(l.amount), commodity: l.commodity, memo: l.memo ?? null })),
  });
  await tx`
    update wm_proposals set status = 'approved', transaction_id = ${transactionId}, postings = ${json(tx, lines)},
           description = ${description}
    where id = ${id}`;
  if (p.scheduleKey) await afterScheduleApproved(tx, p.scheduleKey, transactionId);
  return transactionId;
}

export interface ApproveOptions extends ProposalEdit {
  /** "Lần sau tự duyệt khi giống thế này": save a rule from this line (pattern defaults to a suggestion). */
  learn?: { pattern?: string } | null;
}

export async function approveProposal(
  sql: Sql,
  id: number,
  opts: ApproveOptions = {},
): Promise<{ transactionId: number; ruleId: number | null; alsoApproved: number }> {
  return inTransaction(sql, async (tx) => {
    await lockInbox(tx);
    const transactionId = await approveInTx(tx, id, opts);
    if (!opts.learn) return { transactionId, ruleId: null, alsoApproved: 0 };
    const p = await getProposal(tx, id);
    const ev = p.events[0];
    const counter = p.postings.find((l) => l.role === 'counter')?.accountId;
    if (p.kind !== 'single' || !ev || !counter) {
      throw new LedgerError('invalid_input', 'chỉ học được quy tắc từ một dòng sao kê có tài khoản đối ứng');
    }
    const ruleId = await insertRule(tx, {
      pattern: opts.learn.pattern?.trim() || suggestPattern(ev.description) || ev.description,
      source: ev.source,
      accountId: ev.accountId,
      sign: dec(ev.amount).isNegative() ? -1 : 1,
      counterAccountId: counter,
      autoApprove: true,
    });
    const { approved } = await applyRulesToPending(tx);
    return { transactionId, ruleId, alsoApproved: approved };
  });
}

/** Keep a proposal pending with another counter account or description. */
export async function updateProposal(sql: Sql, id: number, edit: ProposalEdit): Promise<void> {
  await inTransaction(sql, async (tx) => {
    const p = await lockPending(tx, id);
    const { lines, description } = await applyEdit(tx, p, edit);
    await tx`update wm_proposals set postings = ${json(tx, lines)}, description = ${description} where id = ${id}`;
  });
}

/** Nothing goes to the ledger; the statement line stays recorded as seen. */
export async function skipProposal(sql: Sql, id: number): Promise<void> {
  await inTransaction(sql, async (tx) => {
    await lockPending(tx, id);
    await tx`update wm_proposals set status = 'skipped' where id = ${id}`;
  });
}

// ── Match rules ──────────────────────────────────────────────────────────────────────────────

export interface NewMatchRule {
  pattern: string;
  kind?: 'contains' | 'regex';
  source?: string | null;
  accountId?: number | null;
  sign?: -1 | 1 | null;
  counterAccountId: number;
  priority?: number;
  autoApprove?: boolean;
}

async function insertRule(tx: Tx, input: NewMatchRule): Promise<number> {
  const pattern = input.pattern.trim();
  if (!pattern) throw new LedgerError('invalid_input', 'mẫu nhận diện trống');
  const kind = input.kind ?? 'contains';
  try {
    compilePattern({ pattern, kind });
  } catch {
    throw new LedgerError('invalid_input', `biểu thức chính quy không hợp lệ: ${pattern}`);
  }
  const ids = [input.counterAccountId, ...(input.accountId ? [input.accountId] : [])];
  const accs = await tx<{ id: number; bookId: number; isPlaceholder: boolean }[]>`
    select id, book_id as "bookId", is_placeholder as "isPlaceholder" from wm_accounts where id in ${tx(ids)}`;
  const counter = accs.find((a) => a.id === input.counterAccountId);
  if (!counter) throw new LedgerError('not_found', `không có tài khoản ${input.counterAccountId}`);
  if (counter.isPlaceholder) throw new LedgerError('invalid_input', 'tài khoản đối ứng phải là tài khoản lá');
  const scope = input.accountId ? accs.find((a) => a.id === input.accountId) : null;
  if (input.accountId && !scope) throw new LedgerError('not_found', `không có tài khoản ${input.accountId}`);
  if (scope && scope.bookId !== counter.bookId) throw new LedgerError('invalid_input', 'tài khoản đối ứng phải cùng sổ');
  const [row] = await tx<{ id: number }[]>`
    insert into wm_match_rules (pattern, kind, source, account_id, sign, counter_account_id, priority, auto_approve)
    values (${pattern}, ${kind}, ${input.source ?? null}, ${input.accountId ?? null}, ${input.sign ?? null},
            ${input.counterAccountId}, ${input.priority ?? 100}, ${input.autoApprove ?? false})
    returning id`;
  if (!row) throw new Error('rule insert returned nothing');
  return row.id;
}

export async function createMatchRule(sql: Sql, input: NewMatchRule): Promise<number> {
  return inTransaction(sql, (tx) => insertRule(tx, input));
}

export async function listMatchRules(sql: Tx): Promise<MatchRule[]> {
  return sql<MatchRule[]>`
    select id, pattern, kind, source, account_id as "accountId", sign, counter_account_id as "counterAccountId",
           priority, auto_approve as "autoApprove", enabled
    from wm_match_rules order by enabled desc, priority, id`;
}

export async function updateMatchRule(
  sql: Sql,
  id: number,
  patch: { priority?: number; autoApprove?: boolean; enabled?: boolean },
): Promise<void> {
  const r = await sql`
    update wm_match_rules set
      priority = coalesce(${patch.priority ?? null}::int, priority),
      auto_approve = coalesce(${patch.autoApprove ?? null}::boolean, auto_approve),
      enabled = coalesce(${patch.enabled ?? null}::boolean, enabled)
    where id = ${id}`;
  if (r.count === 0) throw new LedgerError('not_found', `không có quy tắc #${id}`);
}

/**
 * Run the rules again over pending one-line proposals that still lack a counter account
 * (after a rule was added). Auto-approve rules post them at once.
 */
export async function applyRulesToPending(tx: Tx): Promise<{ assigned: number; approved: number }> {
  const rules = await loadRules(tx);
  if (rules.length === 0) return { assigned: 0, approved: 0 };
  const accounts = await AccountIndex.load(tx);
  const open = (await listProposals(tx, { status: 'pending' })).filter(
    (p) => p.kind === 'single' && !p.hint && p.events.length === 1 && p.postings.some((l) => l.role === 'counter' && l.accountId === null),
  );
  let assigned = 0;
  let approved = 0;
  for (const p of open) {
    const ev = p.events[0];
    if (!ev) continue;
    const rule = pickRule(rules, { ...ev, amount: dec(ev.amount) }, (r) => {
      const c = accounts.byId.get(r.counterAccountId);
      return !!c && !c.isPlaceholder && c.bookId === p.bookId && c.id !== ev.accountId;
    });
    if (!rule) continue;
    const lines = p.postings.map((l) => (l.role === 'counter' ? { ...l, accountId: rule.counterAccountId } : l));
    await tx`update wm_proposals set postings = ${json(tx, lines)}, match_rule_id = ${rule.id} where id = ${p.id}`;
    assigned++;
    if (rule.autoApprove && lines.every((l) => l.accountId !== null)) {
      await approveInTx(tx, p.id);
      approved++;
    }
  }
  return { assigned, approved };
}
