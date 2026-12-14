-- 0009 created wm_goals_id_seq without the sequence grant, so pg_dump as wm_backup failed on
-- "SELECT last_value ... FROM public.wm_goals_id_seq". Re-apply the grant to every wm_ sequence
-- (idempotent); db:check now flags any sequence wm_backup cannot read.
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
