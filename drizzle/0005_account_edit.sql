-- Phase 2a step 0: SPEC lets accounts be renamed, re-assigned to an institution, hidden and shown
-- again, and change currency while they have no postings (src/ledger updateAccount).
-- wm_app gets UPDATE on exactly those columns; type, book, parent and the placeholder flag stay
-- out of reach. wm_check_account still refuses a currency that existing postings contradict, and
-- wm_accounts_audit records every change.
GRANT UPDATE (name, institution, currency, hidden) ON public.wm_accounts TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_accounts FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
