-- ============================================================================
-- DillyIntel v2 — Phase 3: entity resolution and data quality
--
--   1. account_aliases — every name a company is known by
--   2. accounts.contributing_sources — attribution that accumulates instead of
--      overwriting, so primary_source_slug can stop flipping
--   3. recompute_account_scores() — set-based completeness and priority scoring
-- ============================================================================

-- ============================================
-- 1. ALIASES
-- ============================================
CREATE TABLE account_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  alias_type TEXT,                        -- 'legal_name','dba','permit_name','registry_name','manual'
  source_slug TEXT REFERENCES sources(slug),
  confidence NUMERIC DEFAULT 0.8,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(account_id, normalized_alias)
);

CREATE INDEX idx_account_aliases_normalized ON account_aliases(normalized_alias);

ALTER TABLE account_aliases ENABLE ROW LEVEL SECURITY;

-- ============================================
-- 2. SOURCE ATTRIBUTION
--
-- primary_source_slug was being overwritten whenever a higher-confidence
-- adapter touched an unverified account, which destroyed the record of where a
-- row originally came from. It is now write-once; everything that has ever
-- contributed accumulates here instead.
-- ============================================
ALTER TABLE accounts ADD COLUMN contributing_sources TEXT[] DEFAULT '{}';

COMMENT ON COLUMN accounts.primary_source_slug IS 'Set once, at creation. Never changed by a later adapter — use contributing_sources to record subsequent contributors.';
COMMENT ON COLUMN accounts.contributing_sources IS 'Every source that has written to this account, appended on each upsert.';

-- Backfill from what the data itself proves.
UPDATE accounts SET contributing_sources = ARRAY[primary_source_slug]
WHERE primary_source_slug IS NOT NULL;

UPDATE accounts SET contributing_sources = array_append(contributing_sources, 'colorado_sos')
WHERE registry_entity_id IS NOT NULL AND NOT ('colorado_sos' = ANY(contributing_sources));

UPDATE accounts SET contributing_sources = array_append(contributing_sources, 'arcgis_permits')
WHERE permit_count > 0 AND NOT ('arcgis_permits' = ANY(contributing_sources));

UPDATE accounts SET contributing_sources = array_append(contributing_sources, 'manual_seed')
WHERE is_verified = true AND NOT ('manual_seed' = ANY(contributing_sources));

-- ============================================
-- 3. SCORING
--
-- Set-based on purpose: 22k accounts scored one-by-one from a script is tens of
-- thousands of round trips. This runs as a single statement per column.
-- ============================================
CREATE OR REPLACE FUNCTION recompute_account_scores()
RETURNS TABLE(accounts_scored INTEGER)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  n INTEGER;
BEGIN
  -- ---- data_completeness: 0..1, additive evidence of what we actually know --
  WITH facts AS (
    SELECT a.id,
      (EXISTS (SELECT 1 FROM public.account_locations l
                WHERE l.account_id = a.id AND l.address IS NOT NULL))          AS has_address,
      (a.website IS NOT NULL AND a.website <> '')                              AS has_website,
      (a.phone IS NOT NULL AND a.phone <> '')                                  AS has_phone,
      (a.registry_entity_id IS NOT NULL)                                       AS has_registry,
      (EXISTS (SELECT 1 FROM public.people p WHERE p.account_id = a.id))       AS has_person,
      (a.employee_count IS NOT NULL OR (a.employee_range IS NOT NULL AND a.employee_range <> '')) AS has_size,
      (COALESCE(a.permit_count,0) > 0
        OR EXISTS (SELECT 1 FROM public.account_properties ap WHERE ap.account_id = a.id)) AS has_portfolio,
      (a.linkedin_url IS NOT NULL AND a.linkedin_url <> '')                    AS has_linkedin
    FROM public.accounts a
  )
  UPDATE public.accounts a
  SET data_completeness = round((
        CASE WHEN f.has_address   THEN 0.20 ELSE 0 END +
        CASE WHEN f.has_website   THEN 0.15 ELSE 0 END +
        CASE WHEN f.has_phone     THEN 0.15 ELSE 0 END +
        CASE WHEN f.has_registry  THEN 0.10 ELSE 0 END +
        CASE WHEN f.has_person    THEN 0.10 ELSE 0 END +
        CASE WHEN f.has_size      THEN 0.10 ELSE 0 END +
        CASE WHEN f.has_portfolio THEN 0.10 ELSE 0 END +
        CASE WHEN f.has_linkedin  THEN 0.10 ELSE 0 END
      )::numeric, 3)
  FROM facts f
  WHERE f.id = a.id;

  -- ---- priority_score: 0..100 ---------------------------------------------
  -- type (30) + scale (30) + completeness (20) + recent activity (20)
  --
  -- Scale is logarithmic and takes the strongest available signal rather than
  -- summing them: jurisdictions report permit valuation inconsistently, and a
  -- linear scale would let one $300M outlier swamp the whole ranking.
  WITH activity AS (
    SELECT sa.account_id, count(*)::numeric AS recent
    FROM public.signal_accounts sa
    JOIN public.signals s ON s.id = sa.signal_id
    WHERE s.occurred_at >= now() - interval '90 days'
    GROUP BY sa.account_id
  )
  UPDATE public.accounts a
  SET priority_score = round(LEAST(100, (
        CASE a.account_type
          WHEN 'property_manager'     THEN 30
          WHEN 'multifamily_manager'  THEN 30
          WHEN 'institutional_owner'  THEN 30
          WHEN 'general_contractor'   THEN 25
          WHEN 'facility_manager'     THEN 20
          WHEN 'hoa_manager'          THEN 20
          ELSE 10
        END
        + LEAST(30, GREATEST(
            CASE WHEN COALESCE(a.permit_valuation_total,0) > 0
                 THEN log(10, a.permit_valuation_total + 1) * 3.4 ELSE 0 END,
            CASE WHEN COALESCE(a.sqft_managed,0) > 0
                 THEN log(10, a.sqft_managed + 1) * 4.0 ELSE 0 END,
            CASE WHEN COALESCE(a.units_managed,0) > 0
                 THEN log(10, a.units_managed + 1) * 8.0 ELSE 0 END,
            CASE WHEN COALESCE(a.properties_managed_count,0) > 0
                 THEN log(10, a.properties_managed_count + 1) * 11.0 ELSE 0 END
          ))
        + COALESCE(a.data_completeness, 0) * 20
        + LEAST(1.0, COALESCE(act.recent, 0) / 5.0) * 20
      ))::numeric, 2)
  FROM (SELECT id FROM public.accounts) ids
  LEFT JOIN activity act ON act.account_id = ids.id
  WHERE ids.id = a.id;

  SELECT count(*)::int INTO n FROM public.accounts;
  RETURN QUERY SELECT n;
END;
$$;

COMMENT ON FUNCTION recompute_account_scores() IS
'Recomputes data_completeness (0-1) and priority_score (0-100) for every account.
Both are derived: any adapter run invalidates them, so call this after ingestion.
priority_score = account-type weight (max 30) + logarithmic scale signal (max 30)
+ completeness x 20 + 90-day signal activity x 20.';
