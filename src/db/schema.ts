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
  uniqueIndex,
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
export const priceSource = pgEnum('wm_price_source', ['manual', 'provider', 'trade']);
export const costMethod = pgEnum('wm_cost_method', ['avg', 'fifo']);
export const dayCount = pgEnum('wm_day_count', ['act365', 'act360', 'actact', '30_360']);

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
  /** Day-count convention of a bond's coupon accrual (phase 3a). */
  dayCount: dayCount('day_count'),
  /** Currency the price is quoted in: FPT in VND, AAPL in USD. Null for fiat. */
  quote: text('quote').references((): AnyPgColumn => commodities.code),
  /** Display unit: cp, ccq, lượng, chỉ, coin. */
  unit: text('unit'),
  /** Price adapter id (vn-stock, fund-nav, gold, crypto, intl-stock) and the symbol it knows. */
  priceProvider: text('price_provider'),
  providerSymbol: text('provider_symbol'),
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
    /** Investment accounts: how a sale picks its cost (phase 3a). Null means avg. */
    costMethod: costMethod('cost_method'),
    /** Credit cards: the bank's limit, in the account's currency. Null means not entered. */
    creditLimit: money('credit_limit'),
    /** Set when an account that never had postings is removed (SPEC: no row is deleted). */
    removedAt: timestamp('removed_at', { withTimezone: true }),
    /** Manual assets: yearly loss of value on what is left (fraction, 0 < r < 1); null = none. */
    depreciationRate: numeric('depreciation_rate', { precision: 10, scale: 8 }),
    /** First day the rate counts from (the day it was set or changed). */
    depreciationSince: date('depreciation_since'),
    createdAt: createdAt(),
  },
  (t) => [
    // NULLS NOT DISTINCT so two roots of the same name in one book also collide.
    unique('wm_accounts_book_parent_name_key').on(t.bookId, t.parentId, t.name).nullsNotDistinct(),
    check('wm_accounts_credit_limit_chk', sql`${t.creditLimit} >= 0`),
    check('wm_accounts_depreciation_chk', sql`(${t.depreciationRate} is null) = (${t.depreciationSince} is null) and (${t.depreciationRate} is null or (${t.depreciationRate} > 0 and ${t.depreciationRate} < 1))`),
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
    rawEventId: ref('raw_event_id'), // reserved; statement lines link to entries through wm_proposals
    recurringRuleId: ref('recurring_rule_id').references((): AnyPgColumn => recurringRules.id),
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

// ── Phase 2a: statement import, review inbox, rules, budgets, recurring ─────────────────────────

export const matchKind = pgEnum('wm_match_kind', ['contains', 'regex']);
export const proposalKind = pgEnum('wm_proposal_kind', ['single', 'transfer', 'recurring', 'schedule']);
export const proposalStatus = pgEnum('wm_proposal_status', ['pending', 'approved', 'skipped', 'merged']);
export const recurFreq = pgEnum('wm_recur_freq', ['weekly', 'monthly', 'yearly']);

/** One uploaded statement file (a log: importing the same file again adds a row, no raw events). */
export const imports = pgTable('wm_imports', {
  id: id(),
  source: text('source').notNull(),
  accountId: ref('account_id')
    .notNull()
    .references(() => accounts.id),
  fileName: text('file_name').notNull(),
  fileSha256: text('file_sha256').notNull(),
  periodFrom: date('period_from'),
  periodTo: date('period_to'),
  closingBalance: money('closing_balance'),
  rowsTotal: integer('rows_total').notNull(),
  rowsNew: integer('rows_new').notNull(),
  createdAt: createdAt(),
});

/** Integration inbox: one statement line (append-only). Amounts are signed from the account's side. */
export const rawEvents = pgTable(
  'wm_raw_events',
  {
    id: id(),
    importId: ref('import_id').references(() => imports.id),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    occurredOn: date('occurred_on').notNull(),
    amount: money('amount').notNull(),
    commodity: text('commodity')
      .notNull()
      .references(() => commodities.code),
    description: text('description').notNull(),
    /** Fee charged on this line, included in `amount` (positive, same commodity). */
    fee: money('fee'),
    balanceAfter: money('balance_after'),
    /**
     * Which of my accounts this line may pair with as an internal transfer, as the statement says:
     * null = any, 'none' = never (a payment to or from someone else), 'institution:<name>' = only
     * an account at that institution.
     */
    pairWith: text('pair_with'),
    payload: jsonb('payload').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('wm_raw_events_source_external_id_key').on(t.source, t.externalId),
    index('wm_raw_events_account_idx').on(t.accountId, t.occurredOn),
    check('wm_raw_events_amount_nonzero_chk', sql`${t.amount} <> 0`),
    check('wm_raw_events_fee_chk', sql`${t.fee} is null or ${t.fee} > 0`),
    check('wm_raw_events_pair_with_chk', sql`${t.pairWith} is null or ${t.pairWith} = 'none' or ${t.pairWith} like 'institution:_%'`),
  ],
);

export const matchRules = pgTable(
  'wm_match_rules',
  {
    id: id(),
    pattern: text('pattern').notNull(),
    kind: matchKind('kind').notNull().default('contains'),
    /** Scope: only lines from this source / this account; null = any. */
    source: text('source'),
    accountId: ref('account_id').references(() => accounts.id),
    /** 1 = money in, -1 = money out, null = either. */
    sign: smallint('sign'),
    counterAccountId: ref('counter_account_id')
      .notNull()
      .references(() => accounts.id),
    /** Lower runs first. */
    priority: integer('priority').notNull().default(100),
    autoApprove: boolean('auto_approve').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    check('wm_match_rules_sign_chk', sql`${t.sign} is null or ${t.sign} in (-1, 1)`),
    check('wm_match_rules_pattern_chk', sql`length(btrim(${t.pattern})) > 0`),
  ],
);

/** A recurring payment on `account_id`, `amount` signed from that account's side. */
export const recurringRules = pgTable(
  'wm_recurring_rules',
  {
    id: id(),
    name: text('name').notNull(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    counterAccountId: ref('counter_account_id')
      .notNull()
      .references(() => accounts.id),
    amount: money('amount').notNull(),
    commodity: text('commodity')
      .notNull()
      .references(() => commodities.code),
    freq: recurFreq('freq').notNull(),
    interval: smallint('interval').notNull().default(1),
    /** First due date; later ones keep its day of month / weekday. */
    startOn: date('start_on').notNull(),
    endOn: date('end_on'),
    /** Next due date not yet turned into a proposal. */
    nextOn: date('next_on').notNull(),
    autoPost: boolean('auto_post').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    check('wm_recurring_rules_amount_nonzero_chk', sql`${t.amount} <> 0`),
    check('wm_recurring_rules_interval_chk', sql`${t.interval} between 1 and 366`),
  ],
);

/** A proposed entry in the review inbox. `postings` is [{accountId|null, amount, commodity, memo}]. */
export const proposals = pgTable(
  'wm_proposals',
  {
    id: id(),
    kind: proposalKind('kind').notNull(),
    status: proposalStatus('status').notNull().default('pending'),
    bookId: ref('book_id')
      .notNull()
      .references(() => books.id),
    occurredOn: date('occurred_on').notNull(),
    description: text('description').notNull(),
    postings: jsonb('postings').notNull(),
    matchRuleId: ref('match_rule_id').references(() => matchRules.id),
    recurringRuleId: ref('recurring_rule_id').references(() => recurringRules.id),
    dueOn: date('due_on'),
    /** Scheduled event (interest date, maturity, loan instalment): 'deposit:12:maturity:2027-05-15'. */
    scheduleKey: text('schedule_key'),
    transactionId: ref('transaction_id').references(() => transactions.id),
    mergedInto: ref('merged_into').references((): AnyPgColumn => proposals.id),
    /** Something the reviewer should know, e.g. "có thể là nửa kia của bút toán #12". */
    hint: text('hint'),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    unique('wm_proposals_recurring_due_key').on(t.recurringRuleId, t.dueOn),
    unique('wm_proposals_schedule_key').on(t.scheduleKey),
    index('wm_proposals_status_idx').on(t.status, t.occurredOn),
    check('wm_proposals_approved_chk', sql`(${t.status} = 'approved') = (${t.transactionId} is not null)`),
    check('wm_proposals_merged_chk', sql`(${t.status} = 'merged') = (${t.mergedInto} is not null)`),
  ],
);

/** Which statement lines a proposal stands for. A line backs at most one live proposal. */
export const proposalEvents = pgTable(
  'wm_proposal_events',
  {
    id: id(),
    proposalId: ref('proposal_id')
      .notNull()
      .references(() => proposals.id),
    rawEventId: ref('raw_event_id')
      .notNull()
      .references(() => rawEvents.id),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('wm_proposal_events_live_key').on(t.rawEventId).where(sql`${t.active}`),
    index('wm_proposal_events_proposal_idx').on(t.proposalId),
  ],
);

/** Monthly limit for one of the ten personal expense accounts (budget categories). */
export const budgets = pgTable(
  'wm_budgets',
  {
    id: id(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    /** First day of the month. */
    month: date('month').notNull(),
    amount: money('amount').notNull(),
    currency: text('currency')
      .notNull()
      .references(() => commodities.code),
    createdAt: createdAt(),
  },
  (t) => [
    unique('wm_budgets_account_month_key').on(t.accountId, t.month),
    check('wm_budgets_month_chk', sql`extract(day from ${t.month}) = 1`),
    check('wm_budgets_amount_chk', sql`${t.amount} >= 0`),
  ],
);

// ── Phase 3a: prices log, lots, term deposits, lending ──

export const interestMode = pgEnum('wm_interest_mode', ['at_maturity', 'periodic', 'manual']);
export const rollover = pgEnum('wm_rollover', ['none', 'principal', 'principal_interest']);
export const depositClose = pgEnum('wm_deposit_close', ['matured', 'rolled', 'early']);
export const repayment = pgEnum('wm_repayment', ['bullet', 'equal_principal', 'annuity', 'custom']);

/** One run of a price adapter (append-only): feeds the stale-price warnings and the sources table. */
export const priceFetches = pgTable(
  'wm_price_fetches',
  {
    id: id(),
    provider: text('provider').notNull(),
    commodity: text('commodity').references(() => commodities.code),
    ok: boolean('ok').notNull(),
    rows: integer('rows').notNull().default(0),
    error: text('error'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('wm_price_fetches_provider_idx').on(t.provider, t.at)],
);

/** A purchase lot (append-only). What is left = quantity − disposals of live (unreversed) sales. */
export const lots = pgTable(
  'wm_lots',
  {
    id: id(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    commodity: text('commodity')
      .notNull()
      .references(() => commodities.code),
    acquiredOn: date('acquired_on').notNull(),
    quantity: money('quantity').notNull(),
    /** Cost per unit including the purchase fee, in cost_commodity. */
    unitCost: money('unit_cost').notNull(),
    /** Trade price per unit before fees. */
    tradePrice: money('trade_price').notNull(),
    costCommodity: text('cost_commodity')
      .notNull()
      .references(() => commodities.code),
    /** Total cost of the lot (quantity × unit_cost, exact as booked). */
    cost: money('cost').notNull(),
    transactionId: ref('transaction_id')
      .notNull()
      .references(() => transactions.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('wm_lots_account_idx').on(t.accountId, t.commodity, t.acquiredOn),
    check('wm_lots_quantity_chk', sql`${t.quantity} > 0`),
    check('wm_lots_cost_chk', sql`${t.cost} >= 0 and ${t.unitCost} >= 0 and ${t.tradePrice} >= 0`),
  ],
);

/** The part of a lot a sale took (append-only). */
export const lotDisposals = pgTable(
  'wm_lot_disposals',
  {
    id: id(),
    lotId: ref('lot_id')
      .notNull()
      .references(() => lots.id),
    transactionId: ref('transaction_id')
      .notNull()
      .references(() => transactions.id),
    quantity: money('quantity').notNull(),
    cost: money('cost').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('wm_lot_disposals_lot_idx').on(t.lotId),
    check('wm_lot_disposals_quantity_chk', sql`${t.quantity} > 0 and ${t.cost} >= 0`),
  ],
);

/** Terms of one term-deposit period. Rolling over starts a new row linked by previous_id. */
export const deposits = pgTable(
  'wm_deposits',
  {
    id: id(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    receivableAccountId: ref('receivable_account_id')
      .notNull()
      .references(() => accounts.id),
    /** Where interest and principal are paid out. */
    payoutAccountId: ref('payout_account_id')
      .notNull()
      .references(() => accounts.id),
    principal: money('principal').notNull(),
    currency: text('currency')
      .notNull()
      .references(() => commodities.code),
    /** Annual rate as a fraction: 0.06 for 6 %/năm. */
    rate: numeric('rate', { precision: 12, scale: 8 }).notNull(),
    dayCount: dayCount('day_count').notNull().default('act365'),
    openedOn: date('opened_on').notNull(),
    /** Null only for a manual deposit (open-ended, interest booked by hand). */
    maturesOn: date('matures_on'),
    interestMode: interestMode('interest_mode').notNull().default('at_maturity'),
    periodMonths: smallint('period_months'),
    rollover: rollover('rollover').notNull().default('none'),
    /** Non-term rate paid when closed early, a fraction. */
    earlyRate: numeric('early_rate', { precision: 12, scale: 8 }).notNull().default('0'),
    previousId: ref('previous_id').references((): AnyPgColumn => deposits.id),
    closedOn: date('closed_on'),
    closeKind: depositClose('close_kind'),
    createdAt: createdAt(),
  },
  (t) => [
    index('wm_deposits_account_idx').on(t.accountId),
    check('wm_deposits_principal_chk', sql`${t.principal} > 0`),
    check('wm_deposits_rate_chk', sql`${t.rate} >= 0 and ${t.earlyRate} >= 0`),
    check('wm_deposits_dates_chk', sql`${t.maturesOn} is null or ${t.maturesOn} > ${t.openedOn}`),
    // ::text because ALTER TYPE ... ADD VALUE cannot be used in the transaction that adds it.
    check('wm_deposits_manual_chk', sql`${t.maturesOn} is not null or ${t.interestMode}::text = 'manual'`),
    check('wm_deposits_manual_rollover_chk', sql`${t.interestMode}::text <> 'manual' or ${t.rollover} = 'none'`),
    check(
      'wm_deposits_period_chk',
      sql`(${t.interestMode} = 'periodic') = (${t.periodMonths} is not null and ${t.periodMonths} > 0)`,
    ),
    check('wm_deposits_close_chk', sql`(${t.closedOn} is null) = (${t.closeKind} is null)`),
  ],
);

/** Terms of money lent to someone; the account is the borrower's leaf under Tài sản:Cho vay. */
export const loans = pgTable(
  'wm_loans',
  {
    id: id(),
    accountId: ref('account_id')
      .notNull()
      .references(() => accounts.id),
    counterparty: text('counterparty').notNull(),
    principal: money('principal').notNull(),
    currency: text('currency')
      .notNull()
      .references(() => commodities.code),
    rate: numeric('rate', { precision: 12, scale: 8 }).notNull().default('0'),
    dayCount: dayCount('day_count').notNull().default('act365'),
    disbursedOn: date('disbursed_on').notNull(),
    repayment: repayment('repayment').notNull(),
    collateral: text('collateral'),
    note: text('note'),
    attachments: text('attachments').array().notNull().default(sql`'{}'::text[]`),
    closedOn: date('closed_on'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('wm_loans_account_key').on(t.accountId),
    check('wm_loans_principal_chk', sql`${t.principal} > 0 and ${t.rate} >= 0`),
  ],
);

/** Repayment schedule (append-only); a reschedule writes a new version. */
export const loanInstallments = pgTable(
  'wm_loan_installments',
  {
    id: id(),
    loanId: ref('loan_id')
      .notNull()
      .references(() => loans.id),
    version: smallint('version').notNull(),
    seq: smallint('seq').notNull(),
    dueOn: date('due_on').notNull(),
    principal: money('principal').notNull(),
    interest: money('interest').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('wm_loan_installments_key').on(t.loanId, t.version, t.seq),
    check('wm_loan_installments_amount_chk', sql`${t.principal} >= 0 and ${t.interest} >= 0`),
  ],
);

// ── Phase 3b: goals and forecast assumptions ──

export const goals = pgTable(
  'wm_goals',
  {
    id: id(),
    name: text('name').notNull(),
    metric: text('metric').notNull(),
    target: money('target').notNull(),
    /** Null exactly when the metric is a ratio (savings_rate). */
    currency: text('currency').references(() => commodities.code),
    dueOn: date('due_on').notNull(),
    createdOn: date('created_on').notNull().default(sql`current_date`),
    archived: boolean('archived').notNull().default(false),
  },
  (t) => [
    check('wm_goals_metric_chk', sql`${t.metric} in ('net_worth', 'savings_rate', 'max_debt', 'net_take_home')`),
    check('wm_goals_currency_chk', sql`(${t.currency} is null) = (${t.metric} = 'savings_rate')`),
    check('wm_goals_target_chk', sql`${t.target} >= 0`),
  ],
);

/** Assumed annual return per instrument kind, a fraction (0.08 for 8 %/năm). Feeds the forecast. */
export const forecastAssumptions = pgTable(
  'wm_forecast_assumptions',
  {
    kind: text('kind').primaryKey(),
    annualRate: numeric('annual_rate', { precision: 12, scale: 8 }).notNull(),
  },
  (t) => [check('wm_forecast_assumptions_kind_chk', sql`${t.kind} in ('stock', 'etf', 'fund', 'bond', 'crypto', 'metal', 'other')`)],
);
