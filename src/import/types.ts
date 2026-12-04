/**
 * Statement adapters: a parser turns the bytes of one exported statement into plain lines. It
 * never touches the database; src/ledger/inbox/import.ts stores the lines as raw events.
 */
import type { IsoDate } from '@/src/ledger/types';

export interface StatementLine {
  occurredOn: IsoDate;
  /** Signed from the account's side (money in > 0), canonical decimal string. Includes `fee`. */
  amount: string;
  description: string;
  /** The bank's own reference for the line, when the statement has one. */
  ref: string | null;
  /** Fee charged on this line, positive, already inside `amount`. */
  fee: string | null;
  /** Running balance printed after this line. */
  balanceAfter: string | null;
  /** The original cells, kept in the raw event's payload. */
  raw: Record<string, string>;
  /**
   * What the statement says about the other side, for internal-transfer pairing: absent or null =
   * could be any of my accounts; 'none' = someone else (never pair); { institution } = only an
   * account at that institution (matched loosely: "techcom" finds "Techcombank").
   */
  pairWith?: PairWith;
}

export type PairWith = null | 'none' | { institution: string };

/** pairWith as stored in wm_raw_events.pair_with. */
export function pairWithToDb(p: PairWith | undefined): string | null {
  if (!p) return null;
  return p === 'none' ? 'none' : `institution:${p.institution}`;
}

export interface ParsedStatement {
  lines: StatementLine[];
  periodFrom: IsoDate | null;
  periodTo: IsoDate | null;
  /** Closing balance printed on the statement, becomes a balance assertion. */
  closing: { onDate: IsoDate; amount: string } | null;
  /** Opening balance printed on the statement (checked against the lines, not stored). */
  opening?: { onDate: IsoDate; amount: string } | null;
  /** Currency printed on the statement; the import refuses an account in another currency. */
  currency?: string | null;
}

export interface StatementParser {
  /** Stored as wm_raw_events.source, and what match rules scope on: 'techcombank', 'csv'… */
  id: string;
  label: string;
  /** File extensions this parser reads, lower case without the dot. */
  extensions: string[];
  /** Whether these bytes look like this parser's format (used by "Tự nhận dạng"). */
  detect?(bytes: Uint8Array, fileName: string): boolean;
  parse(bytes: Uint8Array, fileName: string): ParsedStatement;
}

export class StatementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StatementError';
  }
}
