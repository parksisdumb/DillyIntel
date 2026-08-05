-- ============================================================================
-- Rebuild priority_score around what predicts commercial roofing revenue.
--
-- The old formula summed permit VALUATION, which ranked a contractor who built
-- one $300M tower above one pulling forty small jobs. Portfolio size is now the
-- largest lever and permit FREQUENCY replaces dollars.
--
--   PORTFOLIO SCALE    0-35   buildings owned/managed — one relationship, many roofs
--   PERMIT ACTIVITY    0-25   recurring permit volume (see note)
--   ACCOUNT TYPE FIT   0-20   who actually controls a roofing decision
--   DEAL FREQUENCY     0-10   recurring maintenance over one-time capital
--   REACHABILITY       0-10   can a rep act on this today
--
-- NOTE ON PERMIT ACTIVITY. The brief specifies this component as ROOFING
-- SIGNAL driven by roofing_permit_count_12mo. Denver publishes no permit work
-- descriptions, so roofing permits cannot be identified — a full pass over
-- 42,864 permits classifies 0 as roofing. The component therefore runs on
-- repair/replace volume, the closest honest proxy for recurring maintenance
-- spend, with total permit volume as a weaker fallback. It is named
-- score_permit_activity, not score_roofing_signal, so nothing downstream
-- mistakes it for a roofing measurement.
--
-- PERFORMANCE. Child-table facts are gathered as three grouped aggregates and
-- joined once. The correlated-EXISTS form of this query exceeded the statement
-- timeout at 26k accounts: eight subqueries per row is ~200k index probes,
-- against three sequential passes here.
-- ============================================================================

CREATE OR REPLACE FUNCTION recompute_account_scores()
RETURNS TABLE(accounts_scored INTEGER)
LANGUAGE plpgsql
SET search_path = ''
-- Raised for the duration of this call only. PostgREST applies a short
-- statement_timeout to RPC, and a full rescore of 26k accounts across three
-- child tables legitimately exceeds it.
SET statement_timeout = '300s'
AS $$
DECLARE
  n INTEGER;
BEGIN
  CREATE TEMP TABLE _facts ON COMMIT DROP AS
  WITH loc AS (
    SELECT account_id,
           bool_or(address IS NOT NULL) AS has_address,
           bool_or(address IS NOT NULL AND market_slug IS NOT NULL AND is_active) AS reachable
    FROM public.account_locations GROUP BY account_id
  ),
  ppl AS (SELECT account_id FROM public.people GROUP BY account_id),
  prp AS (SELECT account_id FROM public.account_properties GROUP BY account_id)
  SELECT a.id,
         COALESCE(loc.has_address, false) AS has_address,
         COALESCE(loc.reachable, false)   AS reachable,
         (ppl.account_id IS NOT NULL)     AS has_person,
         (prp.account_id IS NOT NULL)     AS has_prop
  FROM public.accounts a
  LEFT JOIN loc ON loc.account_id = a.id
  LEFT JOIN ppl ON ppl.account_id = a.id
  LEFT JOIN prp ON prp.account_id = a.id;

  CREATE INDEX ON _facts (id);

  -- ---- data_completeness ---------------------------------------------------
  UPDATE public.accounts a
  SET data_completeness = round((
        CASE WHEN f.has_address THEN 0.20 ELSE 0 END +
        CASE WHEN a.website IS NOT NULL AND a.website <> '' THEN 0.15 ELSE 0 END +
        CASE WHEN a.phone   IS NOT NULL AND a.phone   <> '' THEN 0.15 ELSE 0 END +
        CASE WHEN a.registry_entity_id IS NOT NULL THEN 0.10 ELSE 0 END +
        CASE WHEN f.has_person THEN 0.10 ELSE 0 END +
        CASE WHEN a.employee_count IS NOT NULL
               OR (a.employee_range IS NOT NULL AND a.employee_range <> '') THEN 0.10 ELSE 0 END +
        CASE WHEN COALESCE(a.total_permit_count,0) > 0 OR f.has_prop THEN 0.10 ELSE 0 END +
        CASE WHEN a.linkedin_url IS NOT NULL AND a.linkedin_url <> '' THEN 0.10 ELSE 0 END
      )::numeric, 3)
  FROM _facts f WHERE f.id = a.id;

  -- ---- component scores ----------------------------------------------------
  UPDATE public.accounts a
  SET score_portfolio = GREATEST(
        CASE
          WHEN COALESCE(a.properties_managed_count,0) >= 100 THEN 35
          WHEN a.properties_managed_count >= 40 THEN 31
          WHEN a.properties_managed_count >= 15 THEN 25
          WHEN a.properties_managed_count >= 5  THEN 16
          WHEN a.properties_managed_count >= 1  THEN 8
          ELSE 0 END,
        CASE
          WHEN COALESCE(a.sqft_managed,0) >= 10000000 THEN 35
          WHEN a.sqft_managed >= 2000000 THEN 31
          WHEN a.sqft_managed >= 500000  THEN 25
          WHEN a.sqft_managed >= 100000  THEN 16
          WHEN a.sqft_managed >= 1       THEN 8
          ELSE 0 END)::numeric,

      score_permit_activity = LEAST(25, GREATEST(
        CASE
          WHEN COALESCE(a.repair_permit_count_12mo,0) >= 11 THEN 25
          WHEN a.repair_permit_count_12mo >= 6 THEN 20
          WHEN a.repair_permit_count_12mo >= 3 THEN 14
          WHEN a.repair_permit_count_12mo >= 1 THEN 8
          ELSE 0 END,
        CASE
          WHEN COALESCE(a.permit_count_12mo,0) >= 11 THEN 12
          WHEN a.permit_count_12mo >= 6 THEN 10
          WHEN a.permit_count_12mo >= 3 THEN 7
          WHEN a.permit_count_12mo >= 1 THEN 4
          ELSE 0 END,
        CASE WHEN COALESCE(a.total_permit_count,0) >= 5 THEN 5 ELSE 0 END))::numeric,

      score_type_fit = (CASE a.account_type
        WHEN 'property_manager'    THEN 20
        WHEN 'multifamily_manager' THEN 20
        WHEN 'institutional_owner' THEN 20
        WHEN 'hoa_manager'         THEN 17
        WHEN 'facility_manager'    THEN 17
        WHEN 'healthcare_system'   THEN 17
        WHEN 'education'           THEN 17
        WHEN 'general_contractor'  THEN 14
        WHEN 'developer'           THEN 14
        WHEN 'hospitality_group'   THEN 12
        WHEN 'restaurant_group'    THEN 12
        WHEN 'architect'           THEN 8
        WHEN 'engineer'            THEN 8
        WHEN 'insurance_broker'    THEN 6
        ELSE 3 END)::numeric,

      score_frequency = (CASE
        WHEN a.account_type IN ('multifamily_manager','hoa_manager','institutional_owner','property_manager')
             AND COALESCE(a.properties_managed_count,0) >= 10 THEN 10
        WHEN COALESCE(a.permit_count_12mo,0) >= 3 THEN 8
        WHEN COALESCE(a.properties_managed_count,0) = 1 THEN 2
        ELSE 0 END)::numeric,

      score_reachability = (
        CASE WHEN f.reachable THEN 4 ELSE 0 END +
        CASE WHEN a.phone IS NOT NULL AND a.phone <> '' THEN 3 ELSE 0 END +
        CASE WHEN f.has_person THEN 3 ELSE 0 END)::numeric
  FROM _facts f WHERE f.id = a.id;

  -- WHERE is required: Supabase enables pg_safeupdate, which rejects an
  -- unqualified UPDATE. The predicate is true for every row by design.
  UPDATE public.accounts
  SET priority_score = round(LEAST(100,
        COALESCE(score_portfolio,0) + COALESCE(score_permit_activity,0) +
        COALESCE(score_type_fit,0) + COALESCE(score_frequency,0) +
        COALESCE(score_reachability,0))::numeric, 2)
  WHERE id IS NOT NULL;

  SELECT count(*)::int INTO n FROM public.accounts;
  RETURN QUERY SELECT n;
END;
$$;
