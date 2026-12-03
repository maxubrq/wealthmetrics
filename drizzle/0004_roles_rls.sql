-- Phase 1b: separate roles, FORCE RLS, minimal grants, pinned search_path (CLAUDE.md rule 7).
--
-- Roles are cluster-wide and carry passwords, so this migration does not create them; it stops
-- if they are missing (docs/DEPLOY.md, tests/setup/global-setup.ts create them).
--   wm_owner   owns every wm_ object; runs migrations and the seed only.
--   wm_app     runtime: minimal DML, never DELETE / TRUNCATE / DDL, owns nothing.
--   wm_backup  pg_dump: SELECT only.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wm_owner')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wm_app')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wm_backup') THEN
    RAISE EXCEPTION 'wm: roles wm_owner, wm_app and wm_backup must exist before this migration (see docs/DEPLOY.md)';
  END IF;
  IF current_user <> 'wm_owner' AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'wm: run migrations as wm_owner (MIGRATION_DATABASE_URL), not %', current_user;
  END IF;
  IF pg_has_role('wm_app', 'wm_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'wm: wm_app must not be a member of wm_owner';
  END IF;
END;
$$;
--> statement-breakpoint

-- A database migrated by another role before 1b (a superuser in local dev): hand everything to wm_owner.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'wm\_%'
             AND pg_get_userbyid(c.relowner) <> 'wm_owner' LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO wm_owner', r.relname);
  END LOOP;
  FOR r IN SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'public' AND t.typtype = 'e' AND t.typname LIKE 'wm\_%'
             AND pg_get_userbyid(t.typowner) <> 'wm_owner' LOOP
    EXECUTE format('ALTER TYPE public.%I OWNER TO wm_owner', r.typname);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname LIKE 'wm\_%'
             AND pg_get_userbyid(p.proowner) <> 'wm_owner' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO wm_owner', r.sig);
  END LOOP;
END;
$$;
--> statement-breakpoint

-- Trigger functions, redefined with schema-qualified tables and a pinned search_path. Without this,
-- a session could create a temp table named wm_transactions and make the guards read it instead.

CREATE OR REPLACE FUNCTION public.wm_check_balanced() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  txn_id bigint;
  txn_status public.wm_txn_status;
  n integer;
  bad record;
BEGIN
  IF TG_TABLE_NAME = 'wm_postings' THEN
    IF TG_OP = 'DELETE' THEN txn_id := OLD.transaction_id; ELSE txn_id := NEW.transaction_id; END IF;
  ELSE
    txn_id := NEW.id;
  END IF;

  SELECT status INTO txn_status FROM public.wm_transactions WHERE id = txn_id;
  IF NOT FOUND OR txn_status <> 'posted' THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO n FROM public.wm_postings WHERE transaction_id = txn_id;
  IF n < 2 THEN
    RAISE EXCEPTION 'wm: posted transaction % has % posting(s), at least 2 are required', txn_id, n
      USING ERRCODE = 'WM001';
  END IF;

  SELECT a.book_id, p.commodity, sum(p.amount) AS total INTO bad
    FROM public.wm_postings p JOIN public.wm_accounts a ON a.id = p.account_id
   WHERE p.transaction_id = txn_id
   GROUP BY a.book_id, p.commodity
  HAVING sum(p.amount) <> 0
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'wm: posted transaction % is unbalanced: book % commodity % sums to %',
      txn_id, bad.book_id, bad.commodity, bad.total
      USING ERRCODE = 'WM001';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_guard_posting() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE')
     AND EXISTS (SELECT 1 FROM public.wm_transactions WHERE id = OLD.transaction_id AND status = 'posted') THEN
    RAISE EXCEPTION 'wm: postings of posted transaction % are immutable; record a reversal instead',
      OLD.transaction_id USING ERRCODE = 'WM002';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND EXISTS (SELECT 1 FROM public.wm_transactions WHERE id = NEW.transaction_id AND status = 'posted') THEN
    RAISE EXCEPTION 'wm: cannot add postings to posted transaction %', NEW.transaction_id
      USING ERRCODE = 'WM002';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_guard_transaction() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'wm: posted transaction % cannot be deleted; record a reversal instead', OLD.id
        USING ERRCODE = 'WM002';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'wm: posted transaction % is immutable; record a reversal instead', OLD.id
      USING ERRCODE = 'WM002';
  END IF;

  IF NEW.status = 'posted' THEN
    NEW.posted_at := coalesce(NEW.posted_at, now());
  ELSE
    NEW.posted_at := NULL;
  END IF;

  IF NEW.reverses_id IS NOT NULL THEN
    IF NEW.reverses_id = NEW.id THEN
      RAISE EXCEPTION 'wm: a transaction cannot reverse itself' USING ERRCODE = 'WM002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.wm_transactions WHERE id = NEW.reverses_id AND status = 'posted') THEN
      RAISE EXCEPTION 'wm: only a posted transaction can be reversed (transaction %)', NEW.reverses_id
        USING ERRCODE = 'WM002';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_block_truncate() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'wm: TRUNCATE on % is not allowed', TG_TABLE_NAME USING ERRCODE = 'WM002';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_check_posting() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  acc record;
BEGIN
  SELECT id, name, currency, is_placeholder INTO acc FROM public.wm_accounts WHERE id = NEW.account_id;
  IF acc.is_placeholder THEN
    RAISE EXCEPTION 'wm: account % (%) is a placeholder and cannot take postings', acc.id, acc.name
      USING ERRCODE = 'WM003';
  END IF;
  IF acc.currency IS NOT NULL AND acc.currency <> NEW.commodity THEN
    RAISE EXCEPTION 'wm: account % (%) holds % only, got %', acc.id, acc.name, acc.currency, NEW.commodity
      USING ERRCODE = 'WM003';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_check_account() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  parent record;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'wm: account cannot be its own parent' USING ERRCODE = 'WM004';
    END IF;
    SELECT book_id, type, is_placeholder INTO parent FROM public.wm_accounts WHERE id = NEW.parent_id;
    IF parent.book_id <> NEW.book_id OR parent.type <> NEW.type THEN
      RAISE EXCEPTION 'wm: account % must share book and type with its parent', NEW.name
        USING ERRCODE = 'WM004';
    END IF;
    IF NOT parent.is_placeholder THEN
      RAISE EXCEPTION 'wm: parent of % is not a placeholder account', NEW.name USING ERRCODE = 'WM004';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.wm_postings WHERE account_id = NEW.id) THEN
    IF NEW.is_placeholder OR NEW.book_id <> OLD.book_id OR NEW.type <> OLD.type THEN
      RAISE EXCEPTION 'wm: account % has postings; its book, type and placeholder flag are fixed', NEW.id
        USING ERRCODE = 'WM004';
    END IF;
    IF NEW.currency IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.wm_postings WHERE account_id = NEW.id AND commodity <> NEW.currency
    ) THEN
      RAISE EXCEPTION 'wm: account % has postings in another commodity than %', NEW.id, NEW.currency
        USING ERRCODE = 'WM004';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_audit() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  before_row jsonb;
  after_row jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;
  INSERT INTO public.wm_audit_log (table_name, row_id, action, before, after)
  VALUES (
    TG_TABLE_NAME,
    coalesce(after_row ->> 'id', before_row ->> 'id', after_row ->> 'code', before_row ->> 'code'),
    TG_OP,
    before_row,
    after_row
  );
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wm_audit_append_only() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'wm: wm_audit_log is append-only' USING ERRCODE = 'WM002';
END;
$$;
--> statement-breakpoint

-- Nobody calls trigger functions directly.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname LIKE 'wm\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
  END LOOP;
END;
$$;
--> statement-breakpoint

-- Every wm_ table: no implicit access, ENABLE + FORCE RLS, read access for wm_app and wm_backup.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'wm\_%' LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, wm_app, wm_backup', t.tablename);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.tablename);
    EXECUTE format('GRANT SELECT ON public.%I TO wm_app, wm_backup', t.tablename);
    EXECUTE format('CREATE POLICY wm_app_select ON public.%I FOR SELECT TO wm_app USING (true)', t.tablename);
    EXECUTE format('CREATE POLICY wm_backup_select ON public.%I FOR SELECT TO wm_backup USING (true)', t.tablename);
  END LOOP;
END;
$$;
--> statement-breakpoint

-- Writes, table by table: only what src/ledger does. No DELETE, no TRUNCATE anywhere.
GRANT INSERT ON public.wm_postings TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_postings FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT ON public.wm_audit_log TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_audit_log FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
-- transactions: insert as draft, then flip status (the guard trigger sets posted_at). The UPDATE
-- policy only reaches drafts, so posted rows stay out of reach even if the trigger were gone.
GRANT INSERT, UPDATE (status) ON public.wm_transactions TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_transactions FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY wm_app_update_draft ON public.wm_transactions FOR UPDATE TO wm_app
  USING (status = 'draft') WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT ON public.wm_accounts TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_accounts FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT, UPDATE (amount, note) ON public.wm_balance_assertions TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_balance_assertions FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_balance_assertions FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT INSERT, UPDATE (price, fetched_at) ON public.wm_prices TO wm_app;
--> statement-breakpoint
CREATE POLICY wm_app_insert ON public.wm_prices FOR INSERT TO wm_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY wm_app_update ON public.wm_prices FOR UPDATE TO wm_app USING (true) WITH CHECK (true);
--> statement-breakpoint
-- wm_books, wm_commodities: read only for wm_app (seeded by wm_owner).

-- Sequences: wm_backup reads them for pg_dump; identity inserts by wm_app need no sequence grant.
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
--> statement-breakpoint

-- drizzle's own bookkeeping table: RLS on (not forced, so wm_owner can still read its history);
-- wm_backup reads it so a backup carries the migration history; wm_app never sees it.
DO $$
BEGIN
  IF to_regclass('public.drizzle_migrations') IS NOT NULL THEN
    ALTER TABLE public.drizzle_migrations ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.drizzle_migrations FROM PUBLIC;
    GRANT SELECT ON public.drizzle_migrations TO wm_backup;
    CREATE POLICY wm_backup_select ON public.drizzle_migrations FOR SELECT TO wm_backup USING (true);
    IF to_regclass('public.drizzle_migrations_id_seq') IS NOT NULL THEN
      GRANT SELECT ON SEQUENCE public.drizzle_migrations_id_seq TO wm_backup;
    END IF;
  END IF;
END;
$$;
