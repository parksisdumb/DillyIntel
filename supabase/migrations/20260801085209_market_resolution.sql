-- ============================================================================
-- DillyIntel v2 — market boundary resolution
--
-- Three-digit zip prefixes cannot separate Denver from Fort Collins: Erie
-- (80516) is Denver metro and Longmont/Loveland (805xx) are Northern Colorado,
-- so the 805 range legitimately spans both. County and city do not overlap at
-- all, so resolution goes county -> city -> zip, and zip is a last resort.
-- ============================================================================

-- ============================================
-- 1. RESOLUTION PRIORITY
--
-- Separate from sort_order on purpose: sort_order is display sequence in the
-- market selector, this is the tiebreak when two markets both match. They
-- happen to agree today; nothing should assume they always will.
-- ============================================
ALTER TABLE markets ADD COLUMN resolution_priority INTEGER DEFAULT 100;

COMMENT ON COLUMN markets.resolution_priority IS 'Tiebreak when an address matches more than one market. Lower wins. Distinct from sort_order, which is display sequence only.';

UPDATE markets SET resolution_priority = 1 WHERE slug = 'denver';
UPDATE markets SET resolution_priority = 2 WHERE slug = 'colorado_springs';
UPDATE markets SET resolution_priority = 3 WHERE slug = 'fort_collins';

-- ============================================
-- 2. DENVER'S REAL ZIP COVERAGE IS 800-804
--
-- 805 belongs to Northern Colorado. Erie is the only Denver-market city in the
-- 805 range, and it is carried by the city rule instead.
-- ============================================
UPDATE markets
SET zip_prefixes = array_remove(zip_prefixes, '805')
WHERE slug = 'denver';

-- ============================================
-- 3. RESOLUTION FUNCTION
--
-- search_path is pinned and tables schema-qualified, matching the other
-- functions in this schema — otherwise a caller-controlled search_path could
-- point "markets" at a different table.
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
  -- 1. County match is authoritative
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

  -- 3. Zip prefix as last resort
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

COMMENT ON FUNCTION resolve_market(TEXT, TEXT, TEXT, TEXT) IS 'Resolve an address to a market slug. Order: county (authoritative), then city, then 3-digit zip prefix (last resort — 805 spans Denver and Northern Colorado). Returns NULL outside covered markets; callers must treat NULL as "not our market", never as a default.';
