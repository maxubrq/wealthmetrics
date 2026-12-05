ALTER TABLE "wm_accounts" ADD COLUMN "credit_limit" numeric(28, 8);--> statement-breakpoint
ALTER TABLE "wm_accounts" ADD CONSTRAINT "wm_accounts_credit_limit_chk" CHECK ("wm_accounts"."credit_limit" >= 0);--> statement-breakpoint
-- Runtime role may set or change a card limit (column-limited, like the other account edits).
GRANT UPDATE (credit_limit) ON public.wm_accounts TO wm_app;
