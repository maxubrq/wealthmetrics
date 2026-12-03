/** Errors raised by the ledger, in TS pre-checks or translated from Postgres (SQLSTATE class WM). */
export type LedgerErrorCode =
  | 'unbalanced' // WM001
  | 'immutable' // WM002
  | 'posting_rule' // WM003
  | 'account_rule' // WM004
  | 'invalid_input'
  | 'not_found'
  | 'missing_rate';

export class LedgerError extends Error {
  constructor(
    public readonly code: LedgerErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'LedgerError';
  }
}

const SQLSTATE: Record<string, LedgerErrorCode> = {
  WM001: 'unbalanced',
  WM002: 'immutable',
  WM003: 'posting_rule',
  WM004: 'account_rule',
};

/** Postgres SQLSTATE of an error from postgres.js, if any. */
export function sqlState(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    const code = (e as { code: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/** Re-throw database invariant violations as LedgerError; anything else unchanged. */
export function translateDbError(e: unknown): never {
  const state = sqlState(e);
  const code = state ? SQLSTATE[state] : undefined;
  if (code) {
    const msg = e instanceof Error ? e.message.replace(/^wm: /, '') : String(e);
    throw new LedgerError(code, msg, { cause: e });
  }
  throw e;
}
