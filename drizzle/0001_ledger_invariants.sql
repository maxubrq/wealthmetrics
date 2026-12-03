-- Ledger invariants, held by Postgres rather than application code (CLAUDE.md rule 3, SPEC "Mô hình dữ liệu").
--
-- Error codes (SQLSTATE, class WM):
--   WM001  posted transaction is unbalanced or has fewer than 2 postings
--   WM002  posted transaction or its postings are immutable
--   WM003  posting rule violated (placeholder account, commodity ≠ account currency)
--   WM004  account tree rule violated
--
-- The only valid way to record an entry is: insert the transaction as 'draft', insert its postings,
-- update it to 'posted'; all inside one database transaction. The balance check is deferred to COMMIT.

-- 1. Balanced: every posted transaction has >= 2 postings and sums to 0 per (book of account, commodity).
CREATE FUNCTION wm_check_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  txn_id bigint;
  txn_status wm_txn_status;
  n integer;
  bad record;
BEGIN
  IF TG_TABLE_NAME = 'wm_postings' THEN
    IF TG_OP = 'DELETE' THEN txn_id := OLD.transaction_id; ELSE txn_id := NEW.transaction_id; END IF;
  ELSE
    txn_id := NEW.id;
  END IF;

  SELECT status INTO txn_status FROM wm_transactions WHERE id = txn_id;
  IF NOT FOUND OR txn_status <> 'posted' THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO n FROM wm_postings WHERE transaction_id = txn_id;
  IF n < 2 THEN
    RAISE EXCEPTION 'wm: posted transaction % has % posting(s), at least 2 are required', txn_id, n
      USING ERRCODE = 'WM001';
  END IF;

  SELECT a.book_id, p.commodity, sum(p.amount) AS total INTO bad
    FROM wm_postings p JOIN wm_accounts a ON a.id = p.account_id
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
CREATE CONSTRAINT TRIGGER wm_postings_balanced
  AFTER INSERT OR UPDATE OR DELETE ON wm_postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION wm_check_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER wm_transactions_balanced
  AFTER INSERT OR UPDATE ON wm_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION wm_check_balanced();
--> statement-breakpoint

-- 2. Immutable once posted. Corrections are reversals.
CREATE FUNCTION wm_guard_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE')
     AND EXISTS (SELECT 1 FROM wm_transactions WHERE id = OLD.transaction_id AND status = 'posted') THEN
    RAISE EXCEPTION 'wm: postings of posted transaction % are immutable; record a reversal instead',
      OLD.transaction_id USING ERRCODE = 'WM002';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND EXISTS (SELECT 1 FROM wm_transactions WHERE id = NEW.transaction_id AND status = 'posted') THEN
    RAISE EXCEPTION 'wm: cannot add postings to posted transaction %', NEW.transaction_id
      USING ERRCODE = 'WM002';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_postings_guard
  BEFORE INSERT OR UPDATE OR DELETE ON wm_postings
  FOR EACH ROW EXECUTE FUNCTION wm_guard_posting();
--> statement-breakpoint
CREATE FUNCTION wm_guard_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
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
    IF NOT EXISTS (SELECT 1 FROM wm_transactions WHERE id = NEW.reverses_id AND status = 'posted') THEN
      RAISE EXCEPTION 'wm: only a posted transaction can be reversed (transaction %)', NEW.reverses_id
        USING ERRCODE = 'WM002';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_transactions_guard
  BEFORE INSERT OR UPDATE OR DELETE ON wm_transactions
  FOR EACH ROW EXECUTE FUNCTION wm_guard_transaction();
--> statement-breakpoint
CREATE FUNCTION wm_block_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'wm: TRUNCATE on % is not allowed', TG_TABLE_NAME USING ERRCODE = 'WM002';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_postings_no_truncate BEFORE TRUNCATE ON wm_postings
  FOR EACH STATEMENT EXECUTE FUNCTION wm_block_truncate();
--> statement-breakpoint
CREATE TRIGGER wm_transactions_no_truncate BEFORE TRUNCATE ON wm_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION wm_block_truncate();
--> statement-breakpoint

-- 3. Posting rules: no postings into placeholder (parent) accounts; an account with a fixed
--    currency only takes postings in that commodity.
CREATE FUNCTION wm_check_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  acc record;
BEGIN
  SELECT id, name, currency, is_placeholder INTO acc FROM wm_accounts WHERE id = NEW.account_id;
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
CREATE TRIGGER wm_postings_rules
  BEFORE INSERT OR UPDATE ON wm_postings
  FOR EACH ROW EXECUTE FUNCTION wm_check_posting();
--> statement-breakpoint

-- 4. Account tree: a child sits in the same book and has the same type as its parent; parents are
--    placeholders; an account that already has postings cannot become a placeholder, move book,
--    change type, or switch to a currency its postings do not use.
CREATE FUNCTION wm_check_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent record;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'wm: account cannot be its own parent' USING ERRCODE = 'WM004';
    END IF;
    SELECT book_id, type, is_placeholder INTO parent FROM wm_accounts WHERE id = NEW.parent_id;
    IF parent.book_id <> NEW.book_id OR parent.type <> NEW.type THEN
      RAISE EXCEPTION 'wm: account % must share book and type with its parent', NEW.name
        USING ERRCODE = 'WM004';
    END IF;
    IF NOT parent.is_placeholder THEN
      RAISE EXCEPTION 'wm: parent of % is not a placeholder account', NEW.name USING ERRCODE = 'WM004';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM wm_postings WHERE account_id = NEW.id) THEN
    IF NEW.is_placeholder OR NEW.book_id <> OLD.book_id OR NEW.type <> OLD.type THEN
      RAISE EXCEPTION 'wm: account % has postings; its book, type and placeholder flag are fixed', NEW.id
        USING ERRCODE = 'WM004';
    END IF;
    IF NEW.currency IS NOT NULL AND EXISTS (
      SELECT 1 FROM wm_postings WHERE account_id = NEW.id AND commodity <> NEW.currency
    ) THEN
      RAISE EXCEPTION 'wm: account % has postings in another commodity than %', NEW.id, NEW.currency
        USING ERRCODE = 'WM004';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_accounts_rules
  BEFORE INSERT OR UPDATE ON wm_accounts
  FOR EACH ROW EXECUTE FUNCTION wm_check_account();
