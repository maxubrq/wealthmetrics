-- Ledger invariants, one row per check: name, ok, detail. Used after a test restore; safe to run
-- read-only against production as wm_backup too.
with
posted as (
  select t.id from public.wm_transactions t where t.status = 'posted'
),
short_entries as (
  select p.id from posted p
  where (select count(*) from public.wm_postings x where x.transaction_id = p.id) < 2
),
unbalanced_entries as (
  select x.transaction_id, a.book_id, x.commodity, sum(x.amount) as total
  from public.wm_postings x
  join posted p on p.id = x.transaction_id
  join public.wm_accounts a on a.id = x.account_id
  group by x.transaction_id, a.book_id, x.commodity
  having sum(x.amount) <> 0
),
unbalanced_books as (
  select a.book_id, x.commodity, sum(x.amount) as total
  from public.wm_postings x
  join posted p on p.id = x.transaction_id
  join public.wm_accounts a on a.id = x.account_id
  group by a.book_id, x.commodity
  having sum(x.amount) <> 0
),
expected_triggers(tbl, name) as (
  values ('wm_postings', 'wm_postings_balanced'), ('wm_transactions', 'wm_transactions_balanced'),
         ('wm_postings', 'wm_postings_guard'), ('wm_transactions', 'wm_transactions_guard'),
         ('wm_postings', 'wm_postings_no_truncate'), ('wm_transactions', 'wm_transactions_no_truncate'),
         ('wm_postings', 'wm_postings_rules'), ('wm_audit_log', 'wm_audit_log_append_only'),
         ('wm_audit_log', 'wm_audit_log_no_truncate')
),
missing_triggers as (
  select e.tbl || '.' || e.name as name from expected_triggers e
  where not exists (
    select 1 from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = e.tbl and g.tgname = e.name and g.tgenabled = 'O'
  )
),
unforced as (
  select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'wm\_%'
    and not (c.relrowsecurity and c.relforcerowsecurity)
)
select 'every posted entry has at least 2 lines' as check, not exists (select 1 from short_entries) as ok,
       coalesce((select string_agg('#' || id, ', ') from (select id from short_entries limit 10) s), '') as detail
union all
select 'every posted entry balances per (book, commodity)', not exists (select 1 from unbalanced_entries),
       coalesce((select string_agg('#' || transaction_id || ' book ' || book_id || ' ' || commodity || ' ' || total, ', ')
                 from (select * from unbalanced_entries limit 10) u), '')
union all
select 'every book balances per commodity', not exists (select 1 from unbalanced_books),
       coalesce((select string_agg('book ' || book_id || ' ' || commodity || ' ' || total, ', ') from unbalanced_books), '')
union all
select 'ledger triggers present and enabled', not exists (select 1 from missing_triggers),
       coalesce((select string_agg(name, ', ') from missing_triggers), '')
union all
select 'row level security forced on every wm_ table', not exists (select 1 from unforced),
       coalesce((select string_agg(relname, ', ') from unforced), '');
