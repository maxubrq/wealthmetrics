/**
 * Ledger schema. Tables are prefixed `wm_`. Money is `numeric(28,8)` and stays a string in TS.
 * Invariants (balance, immutability, posting rules, audit, RLS) live in hand-written SQL
 * migrations under drizzle/, not here: see drizzle/0001_ledger_invariants.sql and later files.
 *
 * Columns marked "reserved" exist now so later phases (lots, categories, raw_events,
 * recurring_rules) can attach foreign keys with ALTER … ADD CONSTRAINT, without changing
 * the shape of the core tables.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const money = (name: string) => numeric(name, { precision: 28, scale: 8 });
const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();
const ref = (name: string) => bigint(name, { mode: 'number' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const commodityKind = pgEnum('wm_commodity_kind', [
  'fiat',
  'stock',
  'etf',
  'fund',
  'bond',
  'crypto',
  'metal',
  'other',
]);
export const accountType = pgEnum('wm_account_type', [
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
]);
export const accountSubtype = pgEnum('wm_account_subtype', [
  'bank',
  'cash',
  'card',
  'wallet',
  'receivable',
  'payable',
  'clearing',
  'investment',
  'deposit',
  'property',
  'loan',
  'insurance',
  'tax',
  'equity',
  'income',
  'expense',
  'other',
]);
export const txnStatus = pgEnum('wm_txn_status', ['draft', 'posted']);
export const priceSource = pgEnum('wm_price_source', ['manual', 'provider']);

export const commodities = pgTable('wm_commodities', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  kind: commodityKind('kind').notNull(),
  decimals: smallint('decimals').notNull(),
  // Bonds (phase 3). Null for everything else.
  faceValue: money('face_value'),
  couponRate: numeric('coupon_rate', { precision: 12, scale: 8 }),
  couponFreq: smallint('coupon_freq'),
  issuedOn: date('issued_on'),
  maturesOn: date('matures_on'),
  issuer: text('issuer'),
  createdAt: createdAt(),
});

export const books = pgTable('wm_books', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  baseCurrency: text('base_currency')
    .notNull()
    .references(() => commodities.code),
  createdAt: createdAt(),
});

export const accounts = pgTable(
  'wm_accounts',
  {
    id: id(),
    bookId: ref('book_id')
      .notNull()
      .references(() => books.id),
    parentId: ref('parent_id').references((): AnyPgColumn => accounts.id),
    name: text('name').notNull(),
    type: accountType('type').notNull(),
    subtype: accountSubtype('subtype').notNull(),
    /** Null means the account may hold several commodities (e.g. an investment account). */
    currency: text('currency').references(() => commodities.code),
    institution: text('institution'),
    openedOn: date('opened_on'),
    closedOn: date('closed_on'),
    /** Parent nodes only aggregate; postings into them are rejected by a trigger. */
    isPlaceholder: boolean('is_placeholder').notNull().default(false),
    hidden: boolean('hidden').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    // NULLS NOT DISTINCT so two roots of the same name in one book also collide.
    unique('wm_accounts_book_parent_name_key').on(t.bookId, t.parentId, t.name).nullsNotDistinct(),
    index('wm_accounts_parent_idx').on(t.parentId),
  ],
);

export const transactions = pgTable(
  'wm_transactions',
  {
    id: id(),
    /** The book the entry was made from. Postings may also touch the other book. */
    bookId: ref('book_id')
      .notNull()
      .references(() => books.id),
    occurredOn: date('occurred_on').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    status: txnStatus('status').notNull().default('draft'),
    description: text('description').notNull(),
    payee: text('payee'),
    source: text('source').notNull(),
    idempotencyKey: text('idempotency_key'),
    reversesId: ref('reverses_id')
      .unique()
      .references((): AnyPgColumn => transactions.id),
    rawEventId: ref('raw_event_id'), // reserved: wm_raw_events (phase 2)
    recurringRuleId: ref('recurring_rule_id'), // reserved: wm_recurring_rules (phase 3)
    createdAt: createdAt(),
  },
  (t) => [
    unique('wm_transactions_source_idempotency_key_key').on(t.source, t.idempotencyKey),
    index('wm_transactions_occurred_on_idx').on(t.occurredOn),
    check('wm_transactions_posted_at_chk', sql`(${t.status} = 'posted') = (${t.postedAt} is not null)`),
  ],
);

export const postings = pgTable(
  'wm_postings',
  {
    id: id(),
    transactionId: ref('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    lineNo: smallint('line_no').notNull(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    amount: money('amount').notNull(),
    commodity: text('commodity')
      .notNull()
      .references(() => commodities.code),
    costAmount: money('cost_amount'), // reserved: purchase cost (phase 3)
    costCommodity: text('cost_commodity').references(() => commodities.code),
    lotId: ref('lot_id'), // reserved: wm_lots (phase 3)
    categoryId: ref('category_id'), // reserved: wm_categories (phase 2)
    memo: text('memo'),
  },
  (t) => [
    unique('wm_postings_txn_line_key').on(t.transactionId, t.lineNo),
    index('wm_postings_account_idx').on(t.accountId, t.commodity),
    check('wm_postings_amount_nonzero_chk', sql`${t.amount} <> 0`),
    check(
      'wm_postings_cost_pair_chk',
      sql`(${t.costAmount} is null) = (${t.costCommodity} is null)`,
    ),
  ],
);

export const balanceAssertions = pgTable(
  'wm_balance_assertions',
  {
    id: id(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    /** The statement balance at the end of this day. */
    onDate: date('on_date').notNull(),
    amount: money('amount').notNull(),
    commodity: text('commodity')
      .notNull()
      .references(() => commodities.code),
    source: text('source').notNull().default('manual'),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [unique('wm_balance_assertions_key').on(t.accountId, t.commodity, t.onDate)],
);

export const prices = pgTable(
  'wm_prices',
  {
    id: id(),
    /** Price of one unit of `commodity`, expressed in `quote`. USD in VND: commodity USD, quote VND. */
    commodity: text('commodity')
      .notNull()
      .references(() => commodities.code),
    quote: text('quote')
      .notNull()
      .references(() => commodities.code),
    onDate: date('on_date').notNull(),
    price: money('price').notNull(),
    source: priceSource('source').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('wm_prices_key').on(t.commodity, t.quote, t.onDate, t.source),
    check('wm_prices_positive_chk', sql`${t.price} > 0`),
  ],
);

export const auditLog = pgTable(
  'wm_audit_log',
  {
    id: id(),
    tableName: text('table_name').notNull(),
    rowId: text('row_id'),
    action: text('action').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actor: text('actor').notNull().default(sql`current_user`),
  },
  (t) => [index('wm_audit_log_row_idx').on(t.tableName, t.rowId)],
);
