CREATE TYPE "public"."wm_account_subtype" AS ENUM('bank', 'cash', 'card', 'wallet', 'receivable', 'payable', 'clearing', 'investment', 'deposit', 'property', 'loan', 'insurance', 'tax', 'equity', 'income', 'expense', 'other');--> statement-breakpoint
CREATE TYPE "public"."wm_account_type" AS ENUM('asset', 'liability', 'equity', 'income', 'expense');--> statement-breakpoint
CREATE TYPE "public"."wm_commodity_kind" AS ENUM('fiat', 'stock', 'etf', 'fund', 'bond', 'crypto', 'metal', 'other');--> statement-breakpoint
CREATE TYPE "public"."wm_price_source" AS ENUM('manual', 'provider');--> statement-breakpoint
CREATE TYPE "public"."wm_txn_status" AS ENUM('draft', 'posted');--> statement-breakpoint
CREATE TABLE "wm_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"book_id" bigint NOT NULL,
	"parent_id" bigint,
	"name" text NOT NULL,
	"type" "wm_account_type" NOT NULL,
	"subtype" "wm_account_subtype" NOT NULL,
	"currency" text,
	"institution" text,
	"opened_on" date,
	"closed_on" date,
	"is_placeholder" boolean DEFAULT false NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_accounts_book_parent_name_key" UNIQUE NULLS NOT DISTINCT("book_id","parent_id","name")
);
--> statement-breakpoint
CREATE TABLE "wm_audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"table_name" text NOT NULL,
	"row_id" text,
	"action" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text DEFAULT current_user NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wm_balance_assertions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_balance_assertions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"on_date" date NOT NULL,
	"amount" numeric(28, 8) NOT NULL,
	"commodity" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_balance_assertions_key" UNIQUE("account_id","commodity","on_date")
);
--> statement-breakpoint
CREATE TABLE "wm_books" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_books_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"base_currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_books_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "wm_commodities" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" "wm_commodity_kind" NOT NULL,
	"decimals" smallint NOT NULL,
	"face_value" numeric(28, 8),
	"coupon_rate" numeric(12, 8),
	"coupon_freq" smallint,
	"issued_on" date,
	"matures_on" date,
	"issuer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wm_postings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_postings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transaction_id" bigint NOT NULL,
	"line_no" smallint NOT NULL,
	"account_id" bigint NOT NULL,
	"amount" numeric(28, 8) NOT NULL,
	"commodity" text NOT NULL,
	"cost_amount" numeric(28, 8),
	"cost_commodity" text,
	"lot_id" bigint,
	"category_id" bigint,
	"memo" text,
	CONSTRAINT "wm_postings_txn_line_key" UNIQUE("transaction_id","line_no"),
	CONSTRAINT "wm_postings_amount_nonzero_chk" CHECK ("wm_postings"."amount" <> 0),
	CONSTRAINT "wm_postings_cost_pair_chk" CHECK (("wm_postings"."cost_amount" is null) = ("wm_postings"."cost_commodity" is null))
);
--> statement-breakpoint
CREATE TABLE "wm_prices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_prices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"commodity" text NOT NULL,
	"quote" text NOT NULL,
	"on_date" date NOT NULL,
	"price" numeric(28, 8) NOT NULL,
	"source" "wm_price_source" NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_prices_key" UNIQUE("commodity","quote","on_date","source"),
	CONSTRAINT "wm_prices_positive_chk" CHECK ("wm_prices"."price" > 0)
);
--> statement-breakpoint
CREATE TABLE "wm_transactions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_transactions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"book_id" bigint NOT NULL,
	"occurred_on" date NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"posted_at" timestamp with time zone,
	"status" "wm_txn_status" DEFAULT 'draft' NOT NULL,
	"description" text NOT NULL,
	"payee" text,
	"source" text NOT NULL,
	"idempotency_key" text,
	"reverses_id" bigint,
	"raw_event_id" bigint,
	"recurring_rule_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_transactions_reverses_id_unique" UNIQUE("reverses_id"),
	CONSTRAINT "wm_transactions_source_idempotency_key_key" UNIQUE("source","idempotency_key"),
	CONSTRAINT "wm_transactions_posted_at_chk" CHECK (("wm_transactions"."status" = 'posted') = ("wm_transactions"."posted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD CONSTRAINT "wm_accounts_book_id_wm_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."wm_books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD CONSTRAINT "wm_accounts_parent_id_wm_accounts_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD CONSTRAINT "wm_accounts_currency_wm_commodities_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_balance_assertions" ADD CONSTRAINT "wm_balance_assertions_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_balance_assertions" ADD CONSTRAINT "wm_balance_assertions_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_books" ADD CONSTRAINT "wm_books_base_currency_wm_commodities_code_fk" FOREIGN KEY ("base_currency") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_postings" ADD CONSTRAINT "wm_postings_transaction_id_wm_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."wm_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_postings" ADD CONSTRAINT "wm_postings_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_postings" ADD CONSTRAINT "wm_postings_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_postings" ADD CONSTRAINT "wm_postings_cost_commodity_wm_commodities_code_fk" FOREIGN KEY ("cost_commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_prices" ADD CONSTRAINT "wm_prices_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_prices" ADD CONSTRAINT "wm_prices_quote_wm_commodities_code_fk" FOREIGN KEY ("quote") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_transactions" ADD CONSTRAINT "wm_transactions_book_id_wm_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."wm_books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_transactions" ADD CONSTRAINT "wm_transactions_reverses_id_wm_transactions_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."wm_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wm_accounts_parent_idx" ON "wm_accounts" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "wm_audit_log_row_idx" ON "wm_audit_log" USING btree ("table_name","row_id");--> statement-breakpoint
CREATE INDEX "wm_postings_account_idx" ON "wm_postings" USING btree ("account_id","commodity");--> statement-breakpoint
CREATE INDEX "wm_transactions_occurred_on_idx" ON "wm_transactions" USING btree ("occurred_on");