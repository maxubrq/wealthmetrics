ALTER TABLE "wm_accounts" ADD COLUMN "depreciation_rate" numeric(10, 8);--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD COLUMN "depreciation_since" date;--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD CONSTRAINT "wm_accounts_depreciation_chk" CHECK (("wm_accounts"."depreciation_rate" is null) = ("wm_accounts"."depreciation_since" is null) and ("wm_accounts"."depreciation_rate" is null or ("wm_accounts"."depreciation_rate" > 0 and "wm_accounts"."depreciation_rate" < 1)));--> statement-breakpoint
-- Runtime role may set, change or clear an asset's depreciation rate (column-limited).
GRANT UPDATE (depreciation_rate, depreciation_since) ON public.wm_accounts TO wm_app;
