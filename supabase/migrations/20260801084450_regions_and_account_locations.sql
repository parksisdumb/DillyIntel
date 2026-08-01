-- ============================================================================
-- DillyIntel v2 — Phase 1.5
--
-- Additive only. Nothing is dropped and no existing column changes type.
--
--   1. regions sit above markets; Front Range seeded with 3 markets
--   2. account_locations — the object reps actually target
--   3. people and account_properties point at a specific location
--   4. accounts carry a rollup of their locations, trigger-maintained
--   5. sources become a configurable adapter registry
-- ============================================================================

-- ============================================
-- 1. REGIONS + MARKET EXTENSIONS
-- ============================================
CREATE TABLE regions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  state TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE markets ADD COLUMN region_slug TEXT REFERENCES regions(slug);
ALTER TABLE markets ADD COLUMN msa_name TEXT;
ALTER TABLE markets ADD COLUMN population INTEGER;
ALTER TABLE markets ADD COLUMN sort_order INTEGER DEFAULT 0;

INSERT INTO regions (slug, name, state) VALUES
  ('colorado_front_range', 'Colorado Front Range', 'CO');

UPDATE markets
SET region_slug = 'colorado_front_range',
    msa_name    = 'Denver-Aurora-Lakewood, CO MSA',
    sort_order  = 1
WHERE slug = 'denver';

INSERT INTO markets (slug, name, state, region_slug, msa_name, counties, cities, zip_prefixes, center_lat, center_lng, sort_order) VALUES
(
  'colorado_springs',
  'Colorado Springs',
  'CO',
  'colorado_front_range',
  'Colorado Springs, CO MSA',
  ARRAY['El Paso','Teller'],
  ARRAY['Colorado Springs','Fountain','Monument','Manitou Springs','Woodland Park','Falcon','Security-Widefield','Cimarron Hills','Black Forest','Palmer Lake'],
  ARRAY['808','809'],
  38.8339, -104.8214, 2
),
(
  'fort_collins',
  'Fort Collins / Northern Colorado',
  'CO',
  'colorado_front_range',
  'Fort Collins, CO MSA + Greeley, CO MSA',
  ARRAY['Larimer','Weld'],
  ARRAY['Fort Collins','Loveland','Greeley','Longmont','Windsor','Berthoud','Wellington','Timnath','Johnstown','Milliken','Evans','Estes Park'],
  ARRAY['805','806','807'],
  40.5853, -105.0844, 3
);

-- ============================================
-- 2. ACCOUNT LOCATIONS
--
-- A national firm is one account with many offices. Reps work the office, not
-- the abstract parent, so this is the row that carries the pop-in address.
-- ============================================
CREATE TABLE account_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,

  -- what kind of location
  location_type TEXT NOT NULL DEFAULT 'office',  -- 'headquarters','regional_office','branch_office','office','managed_property_office','satellite'
  location_name TEXT,                             -- 'Denver Office', 'Downtown Denver', 'DTC'

  -- the pop-in address
  address TEXT,
  address_line2 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  county TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  market_slug TEXT REFERENCES markets(slug),
  region_slug TEXT REFERENCES regions(slug),

  -- reach
  phone TEXT,
  email TEXT,

  -- local scale
  employee_count INTEGER,
  properties_managed_count INTEGER,
  sqft_managed BIGINT,
  units_managed INTEGER,

  is_primary BOOLEAN DEFAULT false,               -- the main office for this account in this market
  is_active BOOLEAN DEFAULT true,

  primary_source_slug TEXT REFERENCES sources(slug),
  source_url TEXT,
  confidence NUMERIC DEFAULT 0.5,
  is_verified BOOLEAN DEFAULT false,

  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_account_locations_account ON account_locations(account_id);
CREATE INDEX idx_account_locations_market ON account_locations(market_slug) WHERE is_active = true;
CREATE INDEX idx_account_locations_market_primary ON account_locations(market_slug, is_primary) WHERE is_active = true;
CREATE INDEX idx_account_locations_coords ON account_locations(latitude, longitude);

CREATE TRIGGER account_locations_set_updated_at
  BEFORE UPDATE ON account_locations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================
-- 3. WIRE PEOPLE AND PROPERTIES TO LOCATIONS
-- ============================================
ALTER TABLE people ADD COLUMN account_location_id UUID REFERENCES account_locations(id) ON DELETE SET NULL;
ALTER TABLE people ADD COLUMN market_slug TEXT REFERENCES markets(slug);
CREATE INDEX idx_people_location ON people(account_location_id);
CREATE INDEX idx_people_market ON people(market_slug);

ALTER TABLE account_properties ADD COLUMN account_location_id UUID REFERENCES account_locations(id) ON DELETE SET NULL;
CREATE INDEX idx_account_properties_location ON account_properties(account_location_id);

-- ============================================
-- 4. ACCOUNT-LEVEL ROLLUP
--
-- The existing address columns on accounts stay as the primary/HQ address.
-- These two are derived and must never be written by hand — the trigger below
-- overwrites them on every account_locations change.
-- ============================================
ALTER TABLE accounts ADD COLUMN location_count INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN markets_present TEXT[] DEFAULT '{}';
ALTER TABLE accounts ADD COLUMN region_slug TEXT REFERENCES regions(slug);

COMMENT ON COLUMN accounts.location_count IS 'Derived, trigger-maintained. Counts ACTIVE locations only (is_active = true) — a closed office should not inflate an account''s footprint. Never write directly.';
COMMENT ON COLUMN accounts.markets_present IS 'Derived, trigger-maintained. Distinct market_slug across ACTIVE locations. Never write directly.';

/**
 * Recompute the rollup for one account.
 *
 * Counts only active locations: markets_present drives "who can we reach in
 * Denver", and a shuttered office is not reach. Split out from the trigger so
 * a backfill or repair can call it directly.
 */
CREATE OR REPLACE FUNCTION sync_account_location_rollup(target_account_id UUID)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.accounts a
  SET location_count  = COALESCE(s.cnt, 0),
      markets_present = COALESCE(s.markets, '{}')
  FROM (
    SELECT count(*)::int AS cnt,
           array_agg(DISTINCT l.market_slug)
             FILTER (WHERE l.market_slug IS NOT NULL) AS markets
    FROM public.account_locations l
    WHERE l.account_id = target_account_id
      AND l.is_active
  ) s
  WHERE a.id = target_account_id;
$$;

/**
 * Keep the rollup current on every insert, update, and delete.
 *
 * An UPDATE that moves a location to a different account must refresh BOTH the
 * old and the new parent, or the old account keeps a phantom location forever.
 */
CREATE OR REPLACE FUNCTION account_locations_rollup()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.sync_account_location_rollup(OLD.account_id);
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.account_id IS DISTINCT FROM NEW.account_id THEN
    PERFORM public.sync_account_location_rollup(OLD.account_id);
  END IF;

  PERFORM public.sync_account_location_rollup(NEW.account_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER account_locations_rollup_trg
  AFTER INSERT OR UPDATE OR DELETE ON account_locations
  FOR EACH ROW EXECUTE FUNCTION account_locations_rollup();

-- Backfill. A no-op on an empty database, correct if this ever runs on a
-- populated one.
UPDATE accounts a
SET location_count  = COALESCE(s.cnt, 0),
    markets_present = COALESCE(s.markets, '{}')
FROM (
  SELECT l.account_id,
         count(*)::int AS cnt,
         array_agg(DISTINCT l.market_slug) FILTER (WHERE l.market_slug IS NOT NULL) AS markets
  FROM account_locations l
  WHERE l.is_active
  GROUP BY l.account_id
) s
WHERE a.id = s.account_id;

-- ============================================
-- 5. SOURCE ADAPTER REGISTRY
--
-- One adapter serves many markets with different config, instead of a new
-- script per city.
-- ============================================
ALTER TABLE sources ADD COLUMN adapter_key TEXT;                    -- 'colorado_sos','arcgis_permits','noaa_storm_events','web_research'
ALTER TABLE sources ADD COLUMN config JSONB DEFAULT '{}';           -- endpoint URLs, field mappings, market-specific params
ALTER TABLE sources ADD COLUMN coverage_markets TEXT[] DEFAULT '{}';

-- ============================================
-- RLS — new intel tables
--
-- Same pattern as Phase 1: enabled with zero policies, so anon and
-- authenticated are denied outright and only service_role gets through.
-- Without this, both tables would be world-readable via the anon key.
-- ============================================
ALTER TABLE regions           ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_locations ENABLE ROW LEVEL SECURITY;
