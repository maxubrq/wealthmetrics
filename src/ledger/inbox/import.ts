/**
 * Import a statement file: parse → wm_raw_events (append-only, deduplicated on external_id) →
 * closing balance as a balance assertion → one proposal per new line (process.ts).
 * Importing the same file again stores nothing new and proposes nothing new.
 */
import { createHash } from 'node:crypto';
import type { Sql, Tx } from '@/src/db/client';
import { detectParser, pairWithToDb, parserById, StatementError, type ParsedStatement } from '@/src/import';
import { LedgerError } from '../errors';
import { inTransaction } from '../transactions';
import { externalIds } from './external-id';
import { loadRawEvents, processRawEvent, type Outcome } from './process';
import { AccountIndex, json, loadRules, lockInbox } from './store';

export interface ImportInput {
  parserId: string;
  accountId: number;
  fileName: string;
  bytes: Uint8Array;
}

export interface ImportResult {
  importId: number;
  parserId: string;
  rowsTotal: number;
  rowsNew: number;
  /** before_opening: dated on or before the account's opening balance, stored but not proposed. */
  outcomes: Record<Outcome | 'before_opening', number>;
  openingOn: string | null;
  closing: ParsedStatement['closing'];
}

export async function importStatement(sql: Sql, input: ImportInput): Promise<ImportResult> {
  const parser = input.parserId === 'auto' ? detectParser(input.bytes, input.fileName) : parserById(input.parserId);
  if (!parser) {
    throw new LedgerError(
      'invalid_input',
      input.parserId === 'auto' ? 'không nhận ra định dạng sao kê; chọn định dạng bằng tay' : `không có định dạng "${input.parserId}"`,
    );
  }
  let parsed: ParsedStatement;
  try {
    parsed = parser.parse(input.bytes, input.fileName);
  } catch (e) {
    if (e instanceof StatementError) throw new LedgerError('invalid_input', e.message, { cause: e });
    throw e;
  }
  return importParsed(sql, { ...input, source: parser.id, parsed });
}

/** Same as importStatement, from lines already parsed (tests, future API adapters). */
export async function importParsed(
  sql: Sql,
  input: { source: string; accountId: number; fileName: string; bytes: Uint8Array; parsed: ParsedStatement },
): Promise<ImportResult> {
  const { parsed } = input;
  return inTransaction(sql, async (tx) => {
    await lockInbox(tx);
    const accounts = await AccountIndex.load(tx);
    const account = accounts.byId.get(input.accountId);
    if (!account) throw new LedgerError('not_found', `không có tài khoản ${input.accountId}`);
    if (account.isPlaceholder) throw new LedgerError('invalid_input', 'chọn tài khoản lá có sao kê, không chọn tài khoản cha');
    if (!account.currency) throw new LedgerError('invalid_input', `tài khoản "${account.name}" chưa đặt loại tiền`);
    if (parsed.currency && parsed.currency !== account.currency) {
      throw new LedgerError('invalid_input', `sao kê bằng ${parsed.currency}, tài khoản "${account.name}" giữ ${account.currency}`);
    }

    // Lines up to the account's opening-balance date are already inside that balance: they are
    // kept in the inbox as history but never proposed, or they would be counted twice.
    const [cut] = await tx<{ on: string | null }[]>`
      select max(t.occurred_on)::text as "on" from wm_transactions t
      join wm_postings p on p.transaction_id = t.id
      where t.source = 'opening' and t.status = 'posted' and p.account_id = ${account.id}
        and not exists (select 1 from wm_transactions r where r.reverses_id = t.id)`;
    const openingOn = cut?.on ?? null;

    const ids = externalIds(account.id, parsed.lines);
    const existing = new Set(
      ids.length === 0
        ? []
        : (
            await tx<{ externalId: string }[]>`
              select external_id as "externalId" from wm_raw_events
              where source = ${input.source} and external_id in ${tx(ids)}`
          ).map((r) => r.externalId),
    );
    const fresh = parsed.lines.map((l, i) => ({ l, id: ids[i] ?? '' })).filter((x) => !existing.has(x.id));

    const [imp] = await tx<{ id: number }[]>`
      insert into wm_imports (source, account_id, file_name, file_sha256, period_from, period_to, closing_balance,
                              rows_total, rows_new)
      values (${input.source}, ${account.id}, ${input.fileName},
              ${createHash('sha256').update(input.bytes).digest('hex')}, ${parsed.periodFrom}, ${parsed.periodTo},
              ${parsed.closing?.amount ?? null}, ${parsed.lines.length}, ${fresh.length})
      returning id`;
    if (!imp) throw new Error('import insert returned nothing');

    const newIds: number[] = [];
    for (const { l, id } of fresh) {
      const [row] = await tx<{ id: number }[]>`
        insert into wm_raw_events (import_id, source, external_id, account_id, occurred_on, amount, commodity,
                                   description, fee, balance_after, pair_with, payload)
        values (${imp.id}, ${input.source}, ${id}, ${account.id}, ${l.occurredOn}, ${l.amount}, ${account.currency},
                ${l.description}, ${l.fee}, ${l.balanceAfter}, ${pairWithToDb(l.pairWith)},
                ${json(tx, { ...l.raw, file: input.fileName })})
        on conflict (source, external_id) do nothing
        returning id`;
      if (row) newIds.push(row.id);
    }

    if (parsed.closing) {
      await tx`
        insert into wm_balance_assertions (account_id, on_date, amount, commodity, source, note)
        values (${account.id}, ${parsed.closing.onDate}, ${parsed.closing.amount}, ${account.currency},
                ${`import:${input.source}`}, ${`sao kê ${input.fileName}`})
        on conflict (account_id, commodity, on_date)
        do update set amount = excluded.amount, note = excluded.note`;
    }

    const outcomes: Record<Outcome | 'before_opening', number> = {
      attached: 0, transfer: 0, auto_approved: 0, rule: 0, unmatched: 0, before_opening: 0,
    };
    const ctx = { accounts, rules: await loadRules(tx) };
    for (const ev of await loadRawEvents(tx, newIds)) {
      if (openingOn && ev.occurredOn <= openingOn) outcomes.before_opening++;
      else outcomes[await processRawEvent(tx, ev, ctx)]++;
    }
    return {
      importId: imp.id, parserId: input.source, rowsTotal: parsed.lines.length, rowsNew: newIds.length, outcomes,
      openingOn, closing: parsed.closing,
    };
  });
}

export interface ImportLog {
  id: number;
  source: string;
  accountId: number;
  fileName: string;
  periodFrom: string | null;
  periodTo: string | null;
  closingBalance: string | null;
  rowsTotal: number;
  rowsNew: number;
  createdAt: Date;
}

export async function listImports(sql: Tx, limit = 50): Promise<ImportLog[]> {
  return sql<ImportLog[]>`
    select id, source, account_id as "accountId", file_name as "fileName", period_from as "periodFrom",
           period_to as "periodTo", trim_scale(closing_balance)::text as "closingBalance", rows_total as "rowsTotal",
           rows_new as "rowsNew", created_at as "createdAt"
    from wm_imports order by id desc limit ${limit}`;
}
