-- Audit log: who changed what, when (SPEC "audit_log"). Every wm_ table except the log itself and
-- the migrations table is audited. The log is append-only.

CREATE FUNCTION wm_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  before_row jsonb;
  after_row jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;
  INSERT INTO wm_audit_log (table_name, row_id, action, before, after)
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
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'wm_commodities', 'wm_books', 'wm_accounts', 'wm_transactions', 'wm_postings',
    'wm_balance_assertions', 'wm_prices'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION wm_audit()',
      t || '_audit', t
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION wm_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'wm: wm_audit_log is append-only' USING ERRCODE = 'WM002';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wm_audit_log_append_only
  BEFORE UPDATE OR DELETE ON wm_audit_log
  FOR EACH ROW EXECUTE FUNCTION wm_audit_append_only();
--> statement-breakpoint
CREATE TRIGGER wm_audit_log_no_truncate BEFORE TRUNCATE ON wm_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION wm_block_truncate();
