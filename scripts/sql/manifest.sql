-- One JSON line describing the ledger's contents. Written next to each backup, recomputed on the
-- restored copy, and the two must match. Readable by wm_backup (SELECT-only, RLS policy).
-- The ledger is append-only for every role but wm_owner, so equal counts before and after a dump
-- mean nothing was written in between.
select json_build_object(
  'rows', json_build_object(
    'wm_books', (select count(*) from public.wm_books),
    'wm_commodities', (select count(*) from public.wm_commodities),
    'wm_accounts', (select count(*) from public.wm_accounts),
    'wm_transactions', (select count(*) from public.wm_transactions),
    'wm_postings', (select count(*) from public.wm_postings),
    'wm_balance_assertions', (select count(*) from public.wm_balance_assertions),
    'wm_prices', (select count(*) from public.wm_prices),
    'wm_audit_log', (select count(*) from public.wm_audit_log),
    'wm_imports', (select count(*) from public.wm_imports),
    'wm_raw_events', (select count(*) from public.wm_raw_events),
    'wm_match_rules', (select count(*) from public.wm_match_rules),
    'wm_recurring_rules', (select count(*) from public.wm_recurring_rules),
    'wm_proposals', (select count(*) from public.wm_proposals),
    'wm_proposal_events', (select count(*) from public.wm_proposal_events),
    'wm_budgets', (select count(*) from public.wm_budgets),
    'wm_price_fetches', (select count(*) from public.wm_price_fetches),
    'wm_lots', (select count(*) from public.wm_lots),
    'wm_lot_disposals', (select count(*) from public.wm_lot_disposals),
    'wm_deposits', (select count(*) from public.wm_deposits),
    'wm_loans', (select count(*) from public.wm_loans),
    'wm_loan_installments', (select count(*) from public.wm_loan_installments),
    'wm_goals', (select count(*) from public.wm_goals),
    'wm_forecast_assumptions', (select count(*) from public.wm_forecast_assumptions)
  ),
  'posted_transactions', (select count(*) from public.wm_transactions where status = 'posted'),
  'max_transaction_id', (select coalesce(max(id), 0) from public.wm_transactions),
  'gross_by_commodity', coalesce((
    select json_object_agg(commodity, gross order by commodity) from (
      select p.commodity, sum(abs(p.amount))::text as gross
      from public.wm_postings p join public.wm_transactions t on t.id = p.transaction_id
      where t.status = 'posted' group by p.commodity
    ) g
  ), '{}'::json)
)::text;
