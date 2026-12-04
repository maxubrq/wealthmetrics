-- Phase 2a: statement import (wm_imports, wm_raw_events), review inbox (wm_proposals,
-- wm_proposal_events), match rules, recurring rules and budgets. Tables first (generated from
-- src/db/schema.ts), then by hand: append-only guards, audit, RLS, policies and grants (CLAUDE.md rule 7).
CREATE TYPE "public"."wm_match_kind" AS ENUM('contains', 'regex');--> statement-breakpoint
CREATE TYPE "public"."wm_proposal_kind" AS ENUM('single', 'transfer', 'recurring');--> statement-breakpoint
CREATE TYPE "public"."wm_proposal_status" AS ENUM('pending', 'approved', 'skipped', 'merged');--> statement-breakpoint
CREATE TYPE "public"."wm_recur_freq" AS ENUM('weekly', 'monthly', 'yearly');--> statement-breakpoint
CREATE TABLE "wm_budgets" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_budgets_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" bigint NOT NULL,
	"month" date NOT NULL,
	"amount" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_budgets_account_month_key" UNIQUE("account_id","month"),
	CONSTRAINT "wm_budgets_month_chk" CHECK (extract(day from "wm_budgets"."month") = 1),
	CONSTRAINT "wm_budgets_amount_chk" CHECK ("wm_budgets"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "wm_imports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_imports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"source" text NOT NULL,
	"account_id" bigint NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"period_from" date,
	"period_to" date,
	"closing_balance" numeric(28, 8),
	"rows_total" integer NOT NULL,
	"rows_new" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wm_match_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_match_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"pattern" text NOT NULL,
	"kind" "wm_match_kind" DEFAULT 'contains' NOT NULL,
	"source" text,
	"account_id" bigint,
	"sign" smallint,
	"counter_account_id" bigint NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"auto_approve" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_match_rules_sign_chk" CHECK ("wm_match_rules"."sign" is null or "wm_match_rules"."sign" in (-1, 1)),
	CONSTRAINT "wm_match_rules_pattern_chk" CHECK (length(btrim("wm_match_rules"."pattern")) > 0)
);
--> statement-breakpoint
CREATE TABLE "wm_proposal_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_proposal_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"proposal_id" bigint NOT NULL,
	"raw_event_id" bigint NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wm_proposals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_proposals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" "wm_proposal_kind" NOT NULL,
	"status" "wm_proposal_status" DEFAULT 'pending' NOT NULL,
	"book_id" bigint NOT NULL,
	"occurred_on" date NOT NULL,
	"description" text NOT NULL,
	"postings" jsonb NOT NULL,
	"match_rule_id" bigint,
	"recurring_rule_id" bigint,
	"due_on" date,
	"transaction_id" bigint,
	"merged_into" bigint,
	"hint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "wm_proposals_recurring_due_key" UNIQUE("recurring_rule_id","due_on"),
	CONSTRAINT "wm_proposals_approved_chk" CHECK (("wm_proposals"."status" = 'approved') = ("wm_proposals"."transaction_id" is not null)),
	CONSTRAINT "wm_proposals_merged_chk" CHECK (("wm_proposals"."status" = 'merged') = ("wm_proposals"."merged_into" is not null))
);
--> statement-breakpoint
CREATE TABLE "wm_raw_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_raw_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"import_id" bigint,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"account_id" bigint NOT NULL,
	"occurred_on" date NOT NULL,
	"amount" numeric(28, 8) NOT NULL,
	"commodity" text NOT NULL,
	"description" text NOT NULL,
	"fee" numeric(28, 8),
	"balance_after" numeric(28, 8),
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_raw_events_source_external_id_key" UNIQUE("source","external_id"),
	CONSTRAINT "wm_raw_events_amount_nonzero_chk" CHECK ("wm_raw_events"."amount" <> 0),
	CONSTRAINT "wm_raw_events_fee_chk" CHECK ("wm_raw_events"."fee" is null or "wm_raw_events"."fee" > 0)
);
--> statement-breakpoint
CREATE TABLE "wm_recurring_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_recurring_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"account_id" bigint NOT NULL,
	"counter_account_id" bigint NOT NULL,
	"amount" numeric(28, 8) NOT NULL,
	"commodity" text NOT NULL,
	"freq" "wm_recur_freq" NOT NULL,
	"interval" smallint DEFAULT 1 NOT NULL,
	"start_on" date NOT NULL,
	"end_on" date,
	"next_on" date NOT NULL,
	"auto_post" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wm_recurring_rules_amount_nonzero_chk" CHECK ("wm_recurring_rules"."amount" <> 0),
	CONSTRAINT "wm_recurring_rules_interval_chk" CHECK ("wm_recurring_rules"."interval" between 1 and 366)
);
--> statement-breakpoint
ALTER TABLE "wm_budgets" ADD CONSTRAINT "wm_budgets_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_budgets" ADD CONSTRAINT "wm_budgets_currency_wm_commodities_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_imports" ADD CONSTRAINT "wm_imports_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_match_rules" ADD CONSTRAINT "wm_match_rules_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_match_rules" ADD CONSTRAINT "wm_match_rules_counter_account_id_wm_accounts_id_fk" FOREIGN KEY ("counter_account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposal_events" ADD CONSTRAINT "wm_proposal_events_proposal_id_wm_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."wm_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposal_events" ADD CONSTRAINT "wm_proposal_events_raw_event_id_wm_raw_events_id_fk" FOREIGN KEY ("raw_event_id") REFERENCES "public"."wm_raw_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD CONSTRAINT "wm_proposals_book_id_wm_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."wm_books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD CONSTRAINT "wm_proposals_match_rule_id_wm_match_rules_id_fk" FOREIGN KEY ("match_rule_id") REFERENCES "public"."wm_match_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD CONSTRAINT "wm_proposals_recurring_rule_id_wm_recurring_rules_id_fk" FOREIGN KEY ("recurring_rule_id") REFERENCES "public"."wm_recurring_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD CONSTRAINT "wm_proposals_transaction_id_wm_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."wm_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_proposals" ADD CONSTRAINT "wm_proposals_merged_into_wm_proposals_id_fk" FOREIGN KEY ("merged_into") REFERENCES "public"."wm_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_raw_events" ADD CONSTRAINT "wm_raw_events_import_id_wm_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."wm_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_raw_events" ADD CONSTRAINT "wm_raw_events_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_raw_events" ADD CONSTRAINT "wm_raw_events_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_recurring_rules" ADD CONSTRAINT "wm_recurring_rules_account_id_wm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_recurring_rules" ADD CONSTRAINT "wm_recurring_rules_counter_account_id_wm_accounts_id_fk" FOREIGN KEY ("counter_account_id") REFERENCES "public"."wm_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_recurring_rules" ADD CONSTRAINT "wm_recurring_rules_commodity_wm_commodities_code_fk" FOREIGN KEY ("commodity") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wm_proposal_events_live_key" ON "wm_proposal_events" USING btree ("raw_event_id") WHERE "wm_proposal_events"."active";--> statement-breakpoint
CREATE INDEX "wm_proposal_events_proposal_idx" ON "wm_proposal_events" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX "wm_proposals_status_idx" ON "wm_proposals" USING btree ("status","occurred_on");--> statement-breakpoint
CREATE INDEX "wm_raw_events_account_idx" ON "wm_raw_events" USING btree ("account_id","occurred_on");--> statement-breakpoint
ALTER TABLE "wm_transactions" ADD CONSTRAINT "wm_transactions_recurring_rule_id_wm_recurring_rules_id_fk" FOREIGN KEY ("recurring_rule_id") REFERENCES "public"."wm_recurring_rules"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

-- Statement lines and import logs are append-only, for every role (wm_owner included).
CREATE FUNCTION public.wm_append_only() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'wm: % is append-only', TG_TABLE_NAME USING ERRCODE = 'WM002';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_raw_events_append_only BEFORE UPDATE OR DELETE ON public.wm_raw_events
  FOR EACH ROW EXECUTE FUNCTION public.wm_append_only();
--> statement-breakpoint
CREATE TRIGGER wm_raw_events_no_truncate BEFORE TRUNCATE ON public.wm_raw_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.wm_block_truncate();
--> statement-breakpoint
CREATE TRIGGER wm_imports_append_only BEFORE UPDATE OR DELETE ON public.wm_imports
  FOR EACH ROW EXECUTE FUNCTION public.wm_append_only();
--> statement-breakpoint
CREATE TRIGGER wm_imports_no_truncate BEFORE TRUNCATE ON public.wm_imports
  FOR EACH STATEMENT EXECUTE FUNCTION public.wm_block_truncate();
--> statement-breakpoint

-- A decided proposal (approved, skipped, merged) is history: it no longer changes.
CREATE FUNCTION public.wm_guard_proposal() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'wm: proposals are not deleted; skip it instead' USING ERRCODE = 'WM002';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'wm: proposal % is already %', OLD.id, OLD.status USING ERRCODE = 'WM002';
  END IF;
  IF NEW.status <> 'pending' THEN
    NEW.decided_at := coalesce(NEW.decided_at, now());
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_proposals_guard BEFORE UPDATE OR DELETE ON public.wm_proposals
  FOR EACH ROW EXECUTE FUNCTION public.wm_guard_proposal();
--> statement-breakpoint

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wm_proposals', 'wm_proposal_events', 'wm_match_rules', 'wm_recurring_rules', 'wm_budgets'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.wm_audit()',
      t || '_audit', t
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.wm_append_only() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.wm_guard_proposal() FROM PUBLIC;
--> statement-breakpoint

-- RLS on every new table, read access for wm_app and wm_backup.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'wm_imports', 'wm_raw_events', 'wm_match_rules', 'wm_recurring_rules', 'wm_proposals',
    'wm_proposal_events', 'wm_budgets'
  ] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, wm_app, wm_backup', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT ON public.%I TO wm_app, wm_backup', t);
    EXECUTE format('CREATE POLICY wm_app_select ON public.%I FOR SELECT TO wm_app USING (true)', t);
    EXECUTE format('CREATE POLICY wm_backup_select ON public.%I FOR SELECT TO wm_backup USING (true)', t);
    EXECUTE format('CREATE POLICY wm_app_insert ON public.%I FOR INSERT TO wm_app WITH CHECK (true)', t);
  END LOOP;
END;
$$;
--> statement-breakpoint
GRANT INSERT ON public.wm_imports, public.wm_raw_events TO wm_app;
--> statement-breakpoint
GRANT INSERT, UPDATE (pattern, kind, source, account_id, sign, counter_account_id, priority, auto_approve, enabled)
  ON public.wm_match_rules TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_match_rules FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT, UPDATE (name, counter_account_id, amount, freq, interval, end_on, next_on, auto_post, enabled)
  ON public.wm_recurring_rules TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_recurring_rules FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT, UPDATE (status, occurred_on, description, postings, match_rule_id, transaction_id, merged_into, hint, decided_at)
  ON public.wm_proposals TO wm_app;
--> statement-breakpoint
-- Only pending proposals are reachable for UPDATE (the guard trigger says the same).
CREATE POLICY wm_app_update_pending ON public.wm_proposals FOR UPDATE TO wm_app
  USING (status = 'pending') WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT, UPDATE (active) ON public.wm_proposal_events TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_proposal_events FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT, UPDATE (amount) ON public.wm_budgets TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_budgets FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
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
