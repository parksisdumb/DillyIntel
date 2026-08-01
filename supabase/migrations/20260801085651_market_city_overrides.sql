-- ============================================================================
-- DillyIntel v2 — straddle-city overrides
--
-- County-first resolution breaks for cities that span a county line. Erie sits
-- in both Boulder (Denver market) and Weld (Northern Colorado), so the same
-- city resolved to different markets depending on which county the source
-- happened to record. Since assessor and permit extracts nearly always carry a
-- county, the city rule was effectively unreachable for exactly the addresses
-- that needed it.
--
-- An explicit override list, consulted before county, makes those cities
-- deterministic. This recurs in every new market, so it is a table rather than
-- a special case in code.
-- ============================================================================

CREATE TABLE market_city_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  market_slug TEXT NOT NULL REFERENCES markets(slug),
  reason TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- One ruling per city per state. Postgres does not accept an expression inside
-- a table-level UNIQUE constraint, so the case-insensitive guarantee is carried
-- by a unique index instead — same effect, valid syntax.
CREATE UNIQUE INDEX idx_market_city_overrides_unique
  ON market_city_overrides (upper(city), state);

CREATE INDEX idx_market_city_overrides_lookup
  ON market_city_overrides (state, upper(city));

ALTER TABLE market_city_overrides ENABLE ROW LEVEL SECURITY;

-- ============================================
-- SEED: known Colorado straddle cities
--
-- Load-bearing (county alone gives the wrong market):
--   Erie, Thornton, Northglenn, Brighton  — Adams/Boulder vs Weld
--   Longmont                              — Boulder vs Weld
--   Broomfield                            — carved from four counties in 2001,
--                                           legacy records cite any of them
-- Defensive (county already agrees, listed so the ruling is explicit and
-- survives future market splits):
--   Aurora, Lafayette, Louisville, Superior
-- ============================================
INSERT INTO market_city_overrides (city, state, market_slug, reason) VALUES
  ('Erie', 'CO', 'denver', 'Straddles Boulder and Weld counties; functionally Denver metro'),
  ('Broomfield', 'CO', 'denver', 'City and county coextensive; Denver metro'),
  ('Northglenn', 'CO', 'denver', 'Straddles Adams and Weld counties'),
  ('Thornton', 'CO', 'denver', 'Straddles Adams and Weld counties'),
  ('Brighton', 'CO', 'denver', 'Straddles Adams and Weld counties'),
  ('Aurora', 'CO', 'denver', 'Straddles Arapahoe, Adams, and Douglas counties'),
  ('Longmont', 'CO', 'fort_collins', 'Straddles Boulder and Weld counties; Northern Colorado market'),
  ('Lafayette', 'CO', 'denver', 'Boulder County, Denver metro'),
  ('Louisville', 'CO', 'denver', 'Boulder County, Denver metro'),
  ('Superior', 'CO', 'denver', 'Straddles Boulder and Jefferson counties');

-- ============================================
-- RESOLUTION FUNCTION — overrides first
-- ============================================
CREATE OR REPLACE FUNCTION resolve_market(
  p_county TEXT,
  p_city TEXT,
  p_postal_code TEXT,
  p_state TEXT DEFAULT 'CO'
) RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_market TEXT;
BEGIN
  -- 0. Straddle-city override. Deliberately ahead of county: for a city that
  --    spans a county line, the county is accurate but not decisive, and
  --    trusting it splits one city across two markets depending on which
  --    county the source recorded.
  IF p_city IS NOT NULL THEN
    SELECT o.market_slug INTO v_market
    FROM public.market_city_overrides o
    WHERE o.state = p_state
      AND upper(o.city) = upper(p_city)
    LIMIT 1;
    IF v_market IS NOT NULL THEN RETURN v_market; END IF;
  END IF;

  -- 1. County match is authoritative for everything else
  IF p_county IS NOT NULL THEN
    SELECT slug INTO v_market FROM public.markets
    WHERE state = p_state
      AND upper(p_county) = ANY(SELECT upper(unnest(counties)))
      AND is_active
    ORDER BY resolution_priority LIMIT 1;
    IF v_market IS NOT NULL THEN RETURN v_market; END IF;
  END IF;

  -- 2. City match
  IF p_city IS NOT NULL THEN
    SELECT slug INTO v_market FROM public.markets
    WHERE state = p_state
      AND upper(p_city) = ANY(SELECT upper(unnest(cities)))
      AND is_active
    ORDER BY resolution_priority LIMIT 1;
    IF v_market IS NOT NULL THEN RETURN v_market; END IF;
  END IF;

  -- 3. Zip prefix as last resort. Three digits cannot separate Denver from
  --    Northern Colorado across the 805 range; this is a coarse fallback only.
  IF p_postal_code IS NOT NULL AND length(p_postal_code) >= 3 THEN
    SELECT slug INTO v_market FROM public.markets
    WHERE state = p_state
      AND left(p_postal_code, 3) = ANY(zip_prefixes)
      AND is_active
    ORDER BY resolution_priority LIMIT 1;
    IF v_market IS NOT NULL THEN RETURN v_market; END IF;
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION resolve_market(TEXT, TEXT, TEXT, TEXT) IS
'Resolve an address to a market slug.

Order: market_city_overrides -> county -> city -> 3-digit zip prefix -> NULL.

Overrides come FIRST, ahead of the otherwise-authoritative county, because a
city spanning a county line has a county that is correct but not decisive.
Erie is in both Boulder (Denver) and Weld (Northern Colorado); resolving by
county would file Erie addresses into two different markets depending on which
county the source recorded, with no error to signal it. The override makes one
ruling per city and holds it regardless of the county on the record.

Zip is last: three-digit prefixes cannot separate Denver from Northern Colorado
across 805.

Returns NULL outside covered markets. Callers must treat NULL as "not our
market" and never substitute a default.';
