/**
 * Scheduled proposals (interest dates, maturities, coupons, loan instalments): created once per
 * schedule_key. A statement line already in the inbox for the same money (same account, same
 * amount, within the transfer window, still pending as a one-sided proposal) is absorbed; lines
 * arriving later attach through the usual step 1 of the inbox.
 */
import type { Tx } from '@/src/db/client';
import { insertProposal, mergeInto, type ProposalInsert } from './process';
import { TRANSFER_WINDOW_DAYS } from './transfer';

export async function insertScheduled(tx: Tx, p: ProposalInsert & { scheduleKey: string }): Promise<number | null> {
  const [exists] = await tx`select 1 from wm_proposals where schedule_key = ${p.scheduleKey}`;
  if (exists) return null;
  const event = p.lines.find((l) => l.role === 'event');
  const [seen] = event?.accountId
    ? await tx<{ rawEventId: number; proposalId: number; occurredOn: string }[]>`
        select r.id as "rawEventId", pr.id as "proposalId", r.occurred_on::text as "occurredOn"
        from wm_raw_events r
        join wm_proposal_events pe on pe.raw_event_id = r.id and pe.active
        join wm_proposals pr on pr.id = pe.proposal_id
        where r.account_id = ${event.accountId} and r.amount = ${event.amount}::numeric and r.commodity = ${event.commodity}
          and abs(r.occurred_on - ${p.dueOn ?? p.occurredOn}::date) <= ${TRANSFER_WINDOW_DAYS}
          and pr.kind = 'single' and pr.status = 'pending'
        order by abs(r.occurred_on - ${p.dueOn ?? p.occurredOn}::date), r.id
        limit 1`
    : [];
  const id = await insertProposal(tx, seen ? { ...p, occurredOn: seen.occurredOn } : p, []);
  if (seen) await mergeInto(tx, seen.proposalId, id, seen.rawEventId);
  return id;
}
