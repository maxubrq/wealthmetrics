ALTER TABLE "wm_accounts" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
-- The runtime role removes an unused account by setting removed_at (it has no DELETE anywhere).
GRANT UPDATE (removed_at) ON public.wm_accounts TO wm_app;
--> statement-breakpoint
-- A removed account takes no postings (same checks as before, plus removed_at).
CREATE OR REPLACE FUNCTION public.wm_check_posting() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  acc record;
BEGIN
  SELECT id, name, currency, is_placeholder, removed_at INTO acc FROM public.wm_accounts WHERE id = NEW.account_id;
  IF acc.is_placeholder THEN
    RAISE EXCEPTION 'wm: account % (%) is a placeholder and cannot take postings', acc.id, acc.name
      USING ERRCODE = 'WM003';
  END IF;
  IF acc.removed_at IS NOT NULL THEN
    RAISE EXCEPTION 'wm: account % (%) was removed and cannot take postings', acc.id, acc.name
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
-- Only a leaf that never had a posting can be removed, and a removed account cannot get children.
CREATE OR REPLACE FUNCTION public.wm_check_account() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  parent record;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'wm: account cannot be its own parent' USING ERRCODE = 'WM004';
    END IF;
    SELECT book_id, type, is_placeholder, removed_at INTO parent FROM public.wm_accounts WHERE id = NEW.parent_id;
    IF parent.book_id <> NEW.book_id OR parent.type <> NEW.type THEN
      RAISE EXCEPTION 'wm: account % must share book and type with its parent', NEW.name
        USING ERRCODE = 'WM004';
    END IF;
    IF NOT parent.is_placeholder THEN
      RAISE EXCEPTION 'wm: parent of % is not a placeholder account', NEW.name USING ERRCODE = 'WM004';
    END IF;
    IF parent.removed_at IS NOT NULL THEN
      RAISE EXCEPTION 'wm: parent of % was removed', NEW.name USING ERRCODE = 'WM004';
    END IF;
  END IF;

  IF NEW.removed_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.removed_at IS NULL) THEN
    IF NEW.is_placeholder OR EXISTS (SELECT 1 FROM public.wm_postings WHERE account_id = NEW.id) THEN
      RAISE EXCEPTION 'wm: account % has postings or is a parent; it cannot be removed', NEW.id
        USING ERRCODE = 'WM004';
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
