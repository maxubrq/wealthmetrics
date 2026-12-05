export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
export type AccountSubtype =
  | 'bank'
  | 'cash'
  | 'card'
  | 'wallet'
  | 'receivable'
  | 'payable'
  | 'clearing'
  | 'investment'
  | 'deposit'
  | 'property'
  | 'loan'
  | 'insurance'
  | 'tax'
  | 'equity'
  | 'income'
  | 'expense'
  | 'other';
export type TxnStatus = 'draft' | 'posted';
export type BookCode = 'personal' | 'business';
/** ISO calendar date, 'YYYY-MM-DD'. */
export type IsoDate = string;

export interface Account {
  id: number;
  bookId: number;
  parentId: number | null;
  name: string;
  /** Names from the root down, joined with ':' ("Tài sản:Tiền:Techcombank"). */
  path: string;
  type: AccountType;
  subtype: AccountSubtype;
  currency: string | null;
  institution: string | null;
  isPlaceholder: boolean;
  hidden: boolean;
  sortOrder: number;
  /** Credit cards only: the bank's limit in the account's currency, as a decimal string. */
  creditLimit: string | null;
  /** Hand-valued assets: yearly loss of value on what is left, as a fraction ("0.1"); null = none. */
  depreciationRate: string | null;
  /** The day that rate counts from. */
  depreciationSince: string | null;
}

export interface Book {
  id: number;
  code: BookCode;
  name: string;
  baseCurrency: string;
}

/**
 * Accounts that have an outside statement to reconcile against: bank, cash, cards, wallets,
 * term deposits, and borrowed loans. Lending (asset loans) has no statement.
 */
export function isReconcilable(a: Pick<Account, 'type' | 'subtype' | 'isPlaceholder'>): boolean {
  if (a.isPlaceholder) return false;
  if (['bank', 'cash', 'card', 'wallet', 'deposit'].includes(a.subtype)) return true;
  return a.type === 'liability' && a.subtype === 'loan';
}
