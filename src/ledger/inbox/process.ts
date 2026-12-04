/**
 * Turning one new statement line (raw event) into a proposal, in this order:
 *   1. attach: an existing proposal already books this line (a recurring payment that fell due,
 *      or the other half of a transfer whose first half named this account) → link it, no new entry;
 *   2. pair: an unbooked line on another of my accounts is its other half (SPEC "Chuyển nội bộ")
 *      → one transfer proposal for both lines;
 *   3. rule: the first match rule names the counter account (and may approve it at once);
 *   4. otherwise a proposal whose counter account is left for the review inbox.
 * The result does not depend on which statement is imported first.
 */
import type { Tx } from '@/src/db/client';
import { Decimal, dec, toDb } from '../money';
import type { BookCode } from '../types';
import { approveInTx } from './proposals';
import { pickRule, type MatchRule } from './rules';
import {
  type AccountIndex,
  json,
  type ProposalKind,
  type ProposalLine,
  type ProposalStatus,
  RAW_EVENT_COLUMNS,
  type RawEvent,
} from './store';
import { dayDiff, pairAllowed, TRANSFER_WINDOW_DAYS, transferFee } from './transfer';

export interface InboxContext {
  accounts: AccountIndex;
  rules: MatchRule[];
}

export type Outcome = 'attached' | 'transfer' | 'auto_approved' | 'rule' | 'unmatched';

/** Transfers between the two books go through these accounts so each book balances on its own. */
const CROSS_BOOK: { from: BookCode; to: BookCode; out: string; in: string }[] = [
  { from: 'business', to: 'personal', out: 'Vốn chủ:Rút về Cá nhân', in: 'Thu nhập:Rút từ Kinh doanh' },
];

function clearingAccounts(ctx: InboxContext, outBook: number, inBook: number): { out: number; in: number } | null {
  for (const c of CROSS_BOOK) {
    if (ctx.accounts.bookId(c.from) !== outBook || ctx.accounts.bookId(c.to) !== inBook) continue;
    const out = ctx.accounts.find(outBook, c.out);
    const inn = ctx.accounts.find(inBook, c.in);
    if (out && inn) return { out: out.id, in: inn.id };
  }
  return null;
}

/** Where a bank fee charged on `accountId` goes, in that account's book. */
export function feeAccountFor(ctx: InboxContext, accountId: number): number | null {
  const a = ctx.accounts.get(accountId);
  return (
    ctx.accounts.find(
      a.bookId,
      `Chi phí:Phí chuyển tiền:${a.institution ?? ''}`,
      'Chi phí:Phí chuyển tiền:Ngân hàng',
      'Chi phí:Phí ngân hàng',
      'Chi phí:Khác',
    )?.id ?? null
  );
}

/** A counter account a rule may use for a line on `accountId`: a leaf in the same book. */
export function usableCounter(ctx: InboxContext, accountId: number, counterId: number): boolean {
  const c = ctx.accounts.byId.get(counterId);
  return !!c && !c.isPlaceholder && c.bookId === ctx.accounts.get(accountId).bookId && c.id !== accountId;
}

/** Lines of a one-sided proposal: the statement line, its fee, and the counter account. */
export function singleLines(ctx: InboxContext, ev: RawEvent, counterId: number | null): ProposalLine[] {
  const amount = dec(ev.amount);
  const fee = ev.fee ? dec(ev.fee) : null;
  const lines: ProposalLine[] = [
    { accountId: ev.accountId, amount: ev.amount, commodity: ev.commodity, role: 'event', memo: ev.description },
  ];
  let counter = amount.neg();
  if (fee) {
    lines.push({ accountId: feeAccountFor(ctx, ev.accountId), amount: toDb(fee), commodity: ev.commodity, role: 'fee' });
    counter = counter.minus(fee);
  }
  if (!counter.isZero()) lines.push({ accountId: counterId, amount: toDb(counter), commodity: ev.commodity, role: 'counter' });
  return lines;
}

export interface ProposalInsert {
  kind: ProposalKind;
  status?: ProposalStatus;
  bookId: number;
  occurredOn: string;
  description: string;
  lines: ProposalLine[];
  matchRuleId?: number | null;
  recurringRuleId?: number | null;
  dueOn?: string | null;
  scheduleKey?: string | null;
  mergedInto?: number | null;
  hint?: string | null;
}

export async function insertProposal(tx: Tx, p: ProposalInsert, rawEventIds: number[]): Promise<number> {
  const [row] = await tx<{ id: number }[]>`
    insert into wm_proposals (kind, status, book_id, occurred_on, description, postings, match_rule_id,
                              recurring_rule_id, due_on, schedule_key, merged_into, hint, decided_at)
    values (${p.kind}, ${p.status ?? 'pending'}, ${p.bookId}, ${p.occurredOn}, ${p.description}, ${json(tx, p.lines)},
            ${p.matchRuleId ?? null}, ${p.recurringRuleId ?? null}, ${p.dueOn ?? null}, ${p.scheduleKey ?? null}, ${p.mergedInto ?? null},
            ${p.hint ?? null}, ${p.status && p.status !== 'pending' ? new Date() : null})
    returning id`;
  if (!row) throw new Error('proposal insert returned nothing');
  for (const rawEventId of rawEventIds) {
    await tx`insert into wm_proposal_events (proposal_id, raw_event_id) values (${row.id}, ${rawEventId})`;
  }
  return row.id;
}

/** Move a pending one-sided proposal's line into `into`, marking the old proposal merged. */
export async function mergeInto(tx: Tx, fromProposalId: number, into: number, rawEventId: number): Promise<void> {
  await tx`update wm_proposal_events set active = false where proposal_id = ${fromProposalId} and active`;
  await tx`update wm_proposals set status = 'merged', merged_into = ${into} where id = ${fromProposalId}`;
  await tx`insert into wm_proposal_events (proposal_id, raw_event_id) values (${into}, ${rawEventId})`;
}

/** Live = pending, or approved and its entry not reversed. */
const LIVE = (sql: Tx) => sql`
  (p.status = 'pending' or (p.status = 'approved'
    and not exists (select 1 from wm_transactions rv where rv.reverses_id = p.transaction_id)))`;

/** Step 1: a live proposal with a line on this account, same amount, within the window, not yet backed by a line of this account. */
async function attach(tx: Tx, ev: RawEvent): Promise<boolean> {
  const [hit] = await tx<{ id: number; status: ProposalStatus; kind: ProposalKind }[]>`
    select p.id, p.status, p.kind
    from wm_proposals p
    where ${LIVE(tx)}
      and abs(coalesce(p.due_on, p.occurred_on) - ${ev.occurredOn}::date) <= ${TRANSFER_WINDOW_DAYS}
      and exists (select 1 from jsonb_array_elements(p.postings) x
                  where (x ->> 'accountId')::bigint = ${ev.accountId}
                    and (x ->> 'amount')::numeric = ${ev.amount}::numeric
                    and x ->> 'commodity' = ${ev.commodity})
      and not exists (select 1 from wm_proposal_events pe join wm_raw_events r on r.id = pe.raw_event_id
                      where pe.proposal_id = p.id and pe.active and r.account_id = ${ev.accountId})
    order by abs(coalesce(p.due_on, p.occurred_on) - ${ev.occurredOn}::date), p.occurred_on, p.id
    limit 1`;
  if (!hit) return false;
  await tx`insert into wm_proposal_events (proposal_id, raw_event_id) values (${hit.id}, ${ev.id})`;
  if (hit.status === 'pending' && hit.kind === 'recurring') {
    await tx`update wm_proposals set occurred_on = ${ev.occurredOn} where id = ${hit.id}`;
  }
  return true;
}

interface Candidate extends RawEvent {
  proposalId: number;
  status: ProposalStatus;
  postings: ProposalLine[];
  transactionId: number | null;
}

/** Steps 2–4. */
export async function processRawEvent(tx: Tx, ev: RawEvent, ctx: InboxContext): Promise<Outcome> {
  if (await attach(tx, ev)) return 'attached';

  const account = ctx.accounts.get(ev.accountId);
  const rule = pickRule(ctx.rules, { ...ev, amount: dec(ev.amount) }, (r) => usableCounter(ctx, ev.accountId, r.counterAccountId));

  const candidates = await tx<Candidate[]>`
    select ${RAW_EVENT_COLUMNS(tx)}, p.id as "proposalId", p.status, p.postings, p.transaction_id as "transactionId"
    from wm_raw_events r
    join wm_proposal_events pe on pe.raw_event_id = r.id and pe.active
    join wm_proposals p on p.id = pe.proposal_id and p.kind = 'single' and ${LIVE(tx)}
    where r.account_id <> ${ev.accountId} and r.commodity = ${ev.commodity}
      and sign(r.amount) = -sign(${ev.amount}::numeric)
      and abs(r.occurred_on - ${ev.occurredOn}::date) <= ${TRANSFER_WINDOW_DAYS}`;

  const pairs = candidates
    .map((f) => {
      const [out, inn] = dec(ev.amount).isNegative() ? [ev, f] : [f, ev];
      const fee = transferFee(
        { amount: dec(out.amount), fee: out.fee ? dec(out.fee) : null },
        { amount: dec(inn.amount), fee: inn.fee ? dec(inn.fee) : null },
      );
      const fCounter = f.postings.find((l) => l.role === 'counter')?.accountId ?? null;
      const bothFree = (rule === null || rule.counterAccountId === f.accountId) && (fCounter === null || fCounter === ev.accountId);
      const outBook = ctx.accounts.get(out.accountId).bookId;
      const inBook = ctx.accounts.get(inn.accountId).bookId;
      const clearing = outBook === inBook ? null : clearingAccounts(ctx, outBook, inBook);
      const bookable = outBook === inBook || clearing !== null;
      return { f, out, inn, fee, bothFree, clearing, bookable };
    })
    .filter(
      (c) =>
        c.fee !== null &&
        c.bookable &&
        pairAllowed(ev.pairWith, ctx.accounts.get(c.f.accountId)) &&
        pairAllowed(c.f.pairWith, ctx.accounts.get(ev.accountId)),
    )
    .sort(
      (a, b) =>
        dayDiff(a.f.occurredOn, ev.occurredOn) - dayDiff(b.f.occurredOn, ev.occurredOn) ||
        a.f.occurredOn.localeCompare(b.f.occurredOn) ||
        a.f.externalId.localeCompare(b.f.externalId),
    );

  const pending = pairs.find((c) => c.f.status === 'pending' && c.bothFree);
  if (pending && pending.fee) {
    const { f, out, inn, fee, clearing } = pending;
    const outAcc = ctx.accounts.get(out.accountId);
    const inAcc = ctx.accounts.get(inn.accountId);
    const lines: ProposalLine[] = [
      { accountId: out.accountId, amount: out.amount, commodity: out.commodity, role: 'event', memo: out.description },
    ];
    const feeOut = fee.on === 'out' ? fee.fee : new Decimal(0);
    const feeIn = fee.on === 'in' ? fee.fee : new Decimal(0);
    if (!feeOut.isZero()) {
      lines.push({ accountId: feeAccountFor(ctx, out.accountId), amount: toDb(feeOut), commodity: out.commodity, role: 'fee' });
    }
    if (clearing) {
      lines.push({ accountId: clearing.out, amount: toDb(dec(out.amount).neg().minus(feeOut)), commodity: out.commodity, role: 'clearing' });
      lines.push({ accountId: clearing.in, amount: toDb(dec(inn.amount).plus(feeIn).neg()), commodity: inn.commodity, role: 'clearing' });
    }
    if (!feeIn.isZero()) {
      lines.push({ accountId: feeAccountFor(ctx, inn.accountId), amount: toDb(feeIn), commodity: inn.commodity, role: 'fee' });
    }
    lines.push({ accountId: inn.accountId, amount: inn.amount, commodity: inn.commodity, role: 'event', memo: inn.description });

    const id = await insertProposal(
      tx,
      {
        kind: 'transfer',
        bookId: outAcc.bookId,
        occurredOn: out.occurredOn < inn.occurredOn ? out.occurredOn : inn.occurredOn,
        description: `Chuyển ${outAcc.name} → ${inAcc.name}`,
        lines,
      },
      [ev.id],
    );
    await mergeInto(tx, f.proposalId, id, f.id);
    return 'transfer';
  }

  const approvedTwin = pairs.find((c) => c.f.status === 'approved');
  const hint = approvedTwin
    ? `Có thể là nửa kia của bút toán #${approvedTwin.f.transactionId} (${ctx.accounts.get(approvedTwin.f.accountId).name}); nếu đúng, đảo bút toán đó rồi ghép lại.`
    : null;

  const id = await insertProposal(
    tx,
    {
      kind: 'single',
      bookId: account.bookId,
      occurredOn: ev.occurredOn,
      description: ev.description,
      lines: singleLines(ctx, ev, rule?.counterAccountId ?? null),
      matchRuleId: rule?.id ?? null,
      hint,
    },
    [ev.id],
  );
  if (!rule) return 'unmatched';
  if (rule.autoApprove && !hint) {
    const lines = singleLines(ctx, ev, rule.counterAccountId);
    if (lines.every((l) => l.accountId !== null)) {
      await approveInTx(tx, id);
      return 'auto_approved';
    }
  }
  return 'rule';
}

export async function loadRawEvents(tx: Tx, ids: number[]): Promise<RawEvent[]> {
  if (ids.length === 0) return [];
  return tx<RawEvent[]>`
    select ${RAW_EVENT_COLUMNS(tx)} from wm_raw_events r where r.id in ${tx(ids)} order by r.occurred_on, r.id`;
}
