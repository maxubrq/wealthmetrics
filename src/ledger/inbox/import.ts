/**
 * Import a statement file: parse → wm_raw_events (append-only, deduplicated on external_id) →
 * closing balance as a balance assertion → one proposal per new line (process.ts).
 * Importing the same file again stores nothing new and proposes nothing new.
 */
import { createHash } from 'node:crypto';
import type { Sql, Tx } from '@/src/db/client';
import { parserById, StatementError, type ParsedStatement } from '@/src/import';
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
  rowsTotal: number;
  rowsNew: number;
  outcomes: Record<Outcome, number>;
  closing: ParsedStatement['closing'];
}

export async function importStatement(sql: Sql, input: ImportInput): Promise<ImportResult> {
  const parser = parserById(input.parserId);
  if (!parser) throw new LedgerError('invalid_input', `không có định dạng "${input.parserId}"`);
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
                                   description, fee, balance_after, payload)
        values (${imp.id}, ${input.source}, ${id}, ${account.id}, ${l.occurredOn}, ${l.amount}, ${account.currency},
                ${l.description}, ${l.fee}, ${l.balanceAfter}, ${json(tx, { ...l.raw, file: input.fileName })})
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

    const outcomes: Record<Outcome, number> = { attached: 0, transfer: 0, auto_approved: 0, rule: 0, unmatched: 0 };
    const ctx = { accounts, rules: await loadRules(tx) };
    for (const ev of await loadRawEvents(tx, newIds)) {
      outcomes[await processRawEvent(tx, ev, ctx)]++;
    }
    return { importId: imp.id, rowsTotal: parsed.lines.length, rowsNew: newIds.length, outcomes, closing: parsed.closing };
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
