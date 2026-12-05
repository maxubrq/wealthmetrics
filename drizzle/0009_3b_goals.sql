ALTER TYPE "public"."wm_interest_mode" ADD VALUE 'manual';--> statement-breakpoint
CREATE TABLE "wm_forecast_assumptions" (
	"kind" text PRIMARY KEY NOT NULL,
	"annual_rate" numeric(12, 8) NOT NULL,
	CONSTRAINT "wm_forecast_assumptions_kind_chk" CHECK ("wm_forecast_assumptions"."kind" in ('stock', 'etf', 'fund', 'bond', 'crypto', 'metal', 'other'))
);
--> statement-breakpoint
CREATE TABLE "wm_goals" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wm_goals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"metric" text NOT NULL,
	"target" numeric(28, 8) NOT NULL,
	"currency" text,
	"due_on" date NOT NULL,
	"created_on" date DEFAULT current_date NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	CONSTRAINT "wm_goals_metric_chk" CHECK ("wm_goals"."metric" in ('net_worth', 'savings_rate', 'max_debt', 'net_take_home')),
	CONSTRAINT "wm_goals_currency_chk" CHECK (("wm_goals"."currency" is null) = ("wm_goals"."metric" = 'savings_rate')),
	CONSTRAINT "wm_goals_target_chk" CHECK ("wm_goals"."target" >= 0)
);
--> statement-breakpoint
ALTER TABLE "wm_deposits" DROP CONSTRAINT "wm_deposits_dates_chk";--> statement-breakpoint
ALTER TABLE "wm_deposits" ALTER COLUMN "matures_on" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "wm_goals" ADD CONSTRAINT "wm_goals_currency_wm_commodities_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."wm_commodities"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_manual_chk" CHECK ("wm_deposits"."matures_on" is not null or "wm_deposits"."interest_mode"::text = 'manual');--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_manual_rollover_chk" CHECK ("wm_deposits"."interest_mode"::text <> 'manual' or "wm_deposits"."rollover" = 'none');--> statement-breakpoint
ALTER TABLE "wm_deposits" ADD CONSTRAINT "wm_deposits_dates_chk" CHECK ("wm_deposits"."matures_on" is null or "wm_deposits"."matures_on" > "wm_deposits"."opened_on");
--> statement-breakpoint
-- RLS on both new tables: reads for wm_app and wm_backup, inserts and column-limited updates for wm_app. No DELETE.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wm_goals', 'wm_forecast_assumptions'] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, wm_app, wm_backup', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO wm_app', t);
    EXECUTE format('GRANT SELECT ON public.%I TO wm_backup', t);
    EXECUTE format('CREATE POLICY wm_app_select ON public.%I FOR SELECT TO wm_app USING (true)', t);
    EXECUTE format('CREATE POLICY wm_backup_select ON public.%I FOR SELECT TO wm_backup USING (true)', t);
    EXECUTE format('CREATE POLICY wm_app_insert ON public.%I FOR INSERT TO wm_app WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY wm_app_update ON public.%I FOR UPDATE TO wm_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END;
$$;
--> statement-breakpoint
GRANT UPDATE (name, target, currency, due_on, archived) ON public.wm_goals TO wm_app;
--> statement-breakpoint
GRANT UPDATE (annual_rate) ON public.wm_forecast_assumptions TO wm_app;
--> statement-breakpoint
CREATE TRIGGER wm_goals_audit AFTER INSERT OR UPDATE OR DELETE ON public.wm_goals
  FOR EACH ROW EXECUTE FUNCTION public.wm_audit();
