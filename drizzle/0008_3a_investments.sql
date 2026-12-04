CREATE TYPE "public"."wm_cost_method" AS ENUM('avg', 'fifo');--> statement-breakpoint
CREATE TYPE "public"."wm_day_count" AS ENUM('act365', 'act360', 'actact', '30_360');--> statement-breakpoint
CREATE TYPE "public"."wm_deposit_close" AS ENUM('matured', 'rolled', 'early');--> statement-breakpoint
CREATE TYPE "public"."wm_interest_mode" AS ENUM('at_maturity', 'periodic');--> statement-breakpoint
CREATE TYPE "public"."wm_repayment" AS ENUM('bullet', 'equal_principal', 'annuity', 'custom');--> statement-breakpoint
CREATE TYPE "public"."wm_rollover" AS ENUM('none', 'principal', 'principal_interest');--> statement-breakpoint
ALTER TYPE "public"."wm_price_source" ADD VALUE 'trade';--> statement-breakpoint
ALTER TYPE "public"."wm_proposal_kind" ADD VALUE 'schedule';--> statement-breakpoint
CREATE TABLE "wm_deposits" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_deposits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"receivable_account_id" bigint NOT NULL,
	"payout_account_id" bigint NOT NULL,
	"principal" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"rate" numeric(12, 8) NOT NULL,
	"day_count" "wm_day_count" DEFAULT 'act365' NOT NULL,
	"opened_on" date NOT NULL,
	"matures_on" date NOT NULL,
	"interest_mode" "wm_interest_mode" DEFAULT 'at_maturity' NOT NULL,
	"period_months" smallint,
	"rollover" "wm_rollover" DEFAULT 'none' NOT NULL,
	"early_rate" numeric(12, 8) DEFAULT '0' NOT NULL,
	"previous_id" bigint,
	"closed_on" date,
	"close_kind" "wm_deposit_close",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_deposits_principal_chk" CHECK ("wm_deposits"."principal" > 0),
	CONSTRAINT "wm_deposits_rate_chk" CHECK ("wm_deposits"."rate" >= 0 and "wm_deposits"."early_rate" >= 0),
	CONSTRAINT "wm_deposits_dates_chk" CHECK ("wm_deposits"."matures_on" > "wm_deposits"."opened_on"),
	CONSTRAINT "wm_deposits_period_chk" CHECK (("wm_deposits"."interest_mode" = 'periodic') = ("wm_deposits"."period_months" is not null and "wm_deposits"."period_months" > 0)),
	CONSTRAINT "wm_deposits_close_chk" CHECK (("wm_deposits"."closed_on" is null) = ("wm_deposits"."close_kind" is null))
);
--> statement-breakpoint
CREATE TABLE "wm_loan_installments" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_loan_installments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"loan_id" bigint NOT NULL,
	"version" smallint NOT NULL,
	"seq" smallint NOT NULL,
	"due_on" date NOT NULL,
	"principal" numeric(28, 8) NOT NULL,
	"interest" numeric(28, 8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_loan_installments_key" UNIQUE("loan_id","version","seq"),
	CONSTRAINT "wm_loan_installments_amount_chk" CHECK ("wm_loan_installments"."principal" >= 0 and "wm_loan_installments"."interest" >= 0)
);
--> statement-breakpoint
CREATE TABLE "wm_loans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_loans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"counterparty" text NOT NULL,
	"principal" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"rate" numeric(12, 8) DEFAULT '0' NOT NULL,
	"day_count" "wm_day_count" DEFAULT 'act365' NOT NULL,
	"disbursed_on" date NOT NULL,
	"repayment" "wm_repayment" NOT NULL,
	"collateral" text,
	"note" text,
	"attachments" text[] DEFAULT '{}'::text[] NOT NULL,
	"closed_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_loans_account_key" UNIQUE("account_id"),
	CONSTRAINT "wm_loans_principal_chk" CHECK ("wm_loans"."principal" > 0 and "wm_loans"."rate" >= 0)
);
--> statement-breakpoint
CREATE TABLE "wm_lot_disposals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_lot_disposals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"lot_id" bigint NOT NULL,
	"transaction_id" bigint NOT NULL,
	"quantity" numeric(28, 8) NOT NULL,
	"cost" numeric(28, 8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_lot_disposals_quantity_chk" CHECK ("wm_lot_disposals"."quantity" > 0 and "wm_lot_disposals"."cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "wm_lots" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_lots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"commodity" text NOT NULL,
	"acquired_on" date NOT NULL,
	"quantity" numeric(28, 8) NOT NULL,
	"unit_cost" numeric(28, 8) NOT NULL,
	"trade_price" numeric(28, 8) NOT NULL,
	"cost_commodity" text NOT NULL,
	"cost" numeric(28, 8) NOT NULL,
	"transaction_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_lots_quantity_chk" CHECK ("wm_lots"."quantity" > 0),
	CONSTRAINT "wm_lots_cost_chk" CHECK ("wm_lots"."cost" >= 0 and "wm_lots"."unit_cost" >= 0 and "wm_lots"."trade_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "wm_price_fetches" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_price_fetches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"provider" text NOT NULL,
	"commodity" text,
	"ok" boolean NOT NULL,
	"rows" integer DEFAULT 0 NOT NULL,
	"error" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD COLUMN "cost_method" "wm_cost_method";--> statement-breakpoint
ALTER TABLE "wm_commodities" ADD COLUMN "day_count" "wm_day_count";--> statement-breakpoint
ALTER TABLE "wm_commodities" ADD COLUMN "quote" text;--> statement-breakpoint
ALTER TABLE "wm_commodities" ADD COLUMN "unit" text;--> statement-breakpoint
ALTER TABLE "wm_commodities" ADD COLUMN "price_provider" text;--> statement-breakpoint
ALTER TABLE "wm_commodities" ADD COLUMN "provider_symbol" text;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD COLUMN "schedule_key" text;--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_receivable_account_id_wm_accounts_id_fk" FOREIGN KEY ("receivable_account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_payout_account_id_wm_accounts_id_fk" FOREIGN KEY ("payout_account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_currency_wm_commodities_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_previous_id_wm_deposits_id_fk" FOREIGN KEY ("previous_id") REFERENCES "public"."wm_deposits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_loan_installments" ADD CONSTRAINT "wm_loan_installments_loan_id_wm_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."wm_loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_loans" ADD CONSTRAINT "wm_loans_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_loans" ADD CONSTRAINT "wm_loans_currency_wm_commodities_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_lot_disposals" ADD CONSTRAINT "wm_lot_disposals_lot_id_wm_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."wm_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_lot_disposals" ADD CONSTRAINT "wm_lot_disposals_transaction_id_wm_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."wm_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_lots" ADD CONSTRAINT "wm_lots_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_lots" ADD CONSTRAINT "wm_lots_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_lots" ADD CONSTRAINT "wm_lots_cost_commodity_wm_commodities_code_fk" FOREIGN KEY ("cost_commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_lots" ADD CONSTRAINT "wm_lots_transaction_id_wm_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."wm_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_price_fetches" ADD CONSTRAINT "wm_price_fetches_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wm_deposits_account_idx" ON "wm_deposits" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "wm_lot_disposals_lot_idx" ON "wm_lot_disposals" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "wm_lots_account_idx" ON "wm_lots" USING btree ("account_id","commodity","acquired_on");--> statement-breakpoint
CREATE INDEX "wm_price_fetches_provider_idx" ON "wm_price_fetches" USING btree ("provider","at");--> statement-breakpoint
ALTER TABLE "wm_commodities" ADD CONSTRAINT "wm_commodities_quote_wm_commodities_code_fk" FOREIGN KEY ("quote") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD CONSTRAINT "wm_proposals_schedule_key" UNIQUE("schedule_key");--> statement-breakpoint

-- Lots, disposals, price fetch logs and loan schedules are history: append-only for every role.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wm_lots', 'wm_lot_disposals', 'wm_price_fetches', 'wm_loan_installments'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.wm_append_only()',
      t || '_append_only', t
    );
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.wm_block_truncate()',
      t || '_no_truncate', t
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wm_lots', 'wm_lot_disposals', 'wm_deposits', 'wm_loans', 'wm_loan_installments'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.wm_audit()',
      t || '_audit', t
    );
  END LOOP;
END;
$$;
--> statement-breakpoint

-- RLS on every new table, read access for wm_app and wm_backup, inserts for wm_app.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'wm_price_fetches', 'wm_lots', 'wm_lot_disposals', 'wm_deposits', 'wm_loans', 'wm_loan_installments'
  ] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, wm_app, wm_backup', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO wm_app', t);
    EXECUTE format('GRANT SELECT ON public.%I TO wm_backup', t);
    EXECUTE format('CREATE POLICY wm_app_select ON public.%I FOR SELECT TO wm_app USING (true)', t);
    EXECUTE format('CREATE POLICY wm_backup_select ON public.%I FOR SELECT TO wm_backup USING (true)', t);
    EXECUTE format('CREATE POLICY wm_app_insert ON public.%I FOR INSERT TO wm_app WITH CHECK (true)', t);
  END LOOP;
END;
$$;
--> statement-breakpoint
GRANT UPDATE (closed_on, close_kind) ON public.wm_deposits TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_deposits FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT UPDATE (note, attachments, collateral, closed_on) ON public.wm_loans TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_loans FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
-- New instruments (FPT, BTC, a bond…) are created at runtime; only their price source is editable.
GRANT INSERT, UPDATE (name, unit, price_provider, provider_symbol) ON public.wm_commodities TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_commodities FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_commodities FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT UPDATE (cost_method) ON public.wm_accounts TO wm_app;
--> statement-breakpoint
DO $$
DECLARE
  s record;
BEGIN
  FOR s IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND sequencename LIKE 'wm\_%' LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM PUBLIC', s.sequencename);
    EXECUTE format('GRANT SELECT ON SEQUENCE public.%I TO wm_backup', s.sequencename);
  END LOOP;
END;
$$;
