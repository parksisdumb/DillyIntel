-- ============================================================================
-- Phase 5: portfolio scoring rebuilt for uneven sqft coverage.
--
-- WHY COUNT IS PRIMARY AND SQFT IS ONLY A BONUS — DO NOT "FIX" THIS
--
-- Building sqft exists in only 3 of the 8 counties we ingest: Denver,
-- Jefferson, and Broomfield. Arapahoe, Douglas, Boulder, Adams, and Larimer
-- publish no improvement area at all (verified against the live services on
-- 2026-08-06 — see docs/DATA_SOURCES.md).
--
-- If sqft drove the portfolio score, an account holding 40 parcels in Arapahoe
-- would score below one holding 4 in Denver, purely because of which assessor
-- publishes which column. That is a geography bias masquerading as a ranking.
--
-- So: parcel COUNT carries 0-30 and is available everywhere. sqft adds at most
-- 5 on top, where it happens to be known. An account in a no-sqft county tops
-- out at 30 of 35 — a 5-point ceiling gap rather than a 35-point one.
--
-- Making sqft required would reintroduce the bias. Do not do it unless every
-- county in `properties` actually reports building area.
-- ============================================================================

-- Subtype tags set by the county adapter, for filtering in the UI.
COMMENT ON COLUMN properties.property_subtype IS
'Adapter-assigned tag. Known values: small_multifamily (4-8 unit buildings),
institutional_exempt (churches, private schools, universities, nonprofit
hospitals — NOT government), aviation (hangars), stadium. Null for ordinary
commercial.';

CREATE OR REPLACE FUNCTION recompute_account_scores()
RETURNS TABLE(accounts_scored INTEGER)
LANGUAGE plpgsql
SET search_path = ''
SET statement_timeout = '600s'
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

  UPDATE public.accounts a
  SET
      -- PORTFOLIO 0-35 = count base (0-30, universal) + sqft bonus (0-5, where known)
      score_portfolio = (
        CASE
          WHEN COALESCE(a.properties_managed_count,0) >= 100 THEN 30
          WHEN a.properties_managed_count >= 40 THEN 27
          WHEN a.properties_managed_count >= 15 THEN 22
          WHEN a.properties_managed_count >= 5  THEN 14
          WHEN a.properties_managed_count >= 1  THEN 7
          ELSE 0 END
        + CASE
          WHEN COALESCE(a.sqft_managed,0) >= 10000000 THEN 5
          WHEN a.sqft_managed >= 2000000 THEN 4
          WHEN a.sqft_managed >= 500000  THEN 3
          WHEN a.sqft_managed >= 100000  THEN 2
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
        WHEN 'private_owner'       THEN 14
        WHEN 'hospitality_group'   THEN 12
        WHEN 'restaurant_group'    THEN 12
        WHEN 'architect'           THEN 8
        WHEN 'engineer'            THEN 8
        WHEN 'insurance_broker'    THEN 6
        WHEN 'government'          THEN 1
        ELSE 3 END)::numeric,

      score_frequency = (CASE
        WHEN a.account_type IN ('multifamily_manager','hoa_manager','institutional_owner','property_manager')
             AND COALESCE(a.properties_managed_count,0) >= 10 THEN 10
        WHEN COALESCE(a.permit_count_12mo,0) >= 3 THEN 8
        WHEN COALESCE(a.properties_managed_count,0) >= 10 THEN 8
        WHEN COALESCE(a.properties_managed_count,0) = 1 THEN 2
        ELSE 0 END)::numeric,

      score_reachability = (
        CASE WHEN f.reachable THEN 4 ELSE 0 END +
        CASE WHEN a.phone IS NOT NULL AND a.phone <> '' THEN 3 ELSE 0 END +
        CASE WHEN f.has_person THEN 3 ELSE 0 END)::numeric
  FROM _facts f WHERE f.id = a.id;

  -- pg_safeupdate requires a predicate; this one is true for every row.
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
