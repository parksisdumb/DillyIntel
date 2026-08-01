-- ============================================================================
-- DillyIntel v2 — Phase 1 foundation schema
--
-- Design principles:
--   - Accounts are the primary object
--   - Every table carries source lineage (where from, when, how confident)
--   - Markets are first-class, so Memphis/Dallas/Minneapolis need no schema change
--   - Staging is separate from published
-- ============================================================================

-- ============================================
-- MARKETS: geographic scope definitions
-- ============================================
CREATE TABLE markets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,              -- 'denver', 'memphis', 'dallas'
  name TEXT NOT NULL,                     -- 'Denver Metro'
  state TEXT NOT NULL,                    -- 'CO'
  counties TEXT[] DEFAULT '{}',
  cities TEXT[] DEFAULT '{}',
  zip_prefixes TEXT[] DEFAULT '{}',
  center_lat DOUBLE PRECISION,
  center_lng DOUBLE PRECISION,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ============================================
-- SOURCES: data provenance registry
-- ============================================
CREATE TABLE sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,              -- 'colorado_sos', 'denver_permits', 'noaa_hail'
  name TEXT NOT NULL,
  source_type TEXT NOT NULL,              -- 'state_registry','permit_data','weather','web_research','directory','manual','sec_edgar','procurement'
  url TEXT,
  state TEXT,
  market_slug TEXT REFERENCES markets(slug),
  license_note TEXT,                      -- 'public domain', 'public record - internal use', etc
  refresh_cadence TEXT,                   -- 'daily','weekly','monthly','annual','one_time'
  last_run_at TIMESTAMPTZ,
  last_run_status TEXT,
  last_run_records INTEGER,
  is_enabled BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ============================================
-- ACCOUNTS: the primary object
-- ============================================
CREATE TABLE accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- identity
  name TEXT NOT NULL,
  legal_name TEXT,
  normalized_name TEXT NOT NULL,          -- uppercase, no punctuation, for matching

  -- classification
  account_type TEXT NOT NULL,
  segments TEXT[] DEFAULT '{}',           -- ['office','industrial','multifamily','retail','hospitality','healthcare','education','government']

  -- location: the pop-in address
  address TEXT,
  address_line2 TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  county TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  market_slug TEXT REFERENCES markets(slug),

  -- reach
  website TEXT,
  phone TEXT,
  linkedin_url TEXT,

  -- profile
  description TEXT,
  employee_count INTEGER,
  employee_range TEXT,                    -- '1-10','11-50','51-200','201-500','501-1000','1000+'
  year_founded INTEGER,

  -- scale indicators (what makes them a big fish)
  properties_managed_count INTEGER,
  sqft_managed BIGINT,
  units_managed INTEGER,                  -- for multifamily

  -- corporate structure
  parent_account_id UUID REFERENCES accounts(id),
  is_national BOOLEAN DEFAULT false,
  is_local_office BOOLEAN DEFAULT false,
  hq_city TEXT,
  hq_state TEXT,

  -- state registry linkage (varies by state)
  registry_entity_id TEXT,
  registry_status TEXT,
  registry_formation_date DATE,
  registry_agent_name TEXT,
  registry_agent_address TEXT,

  -- scoring
  priority_score NUMERIC DEFAULT 0,       -- computed: size + signals + fit
  data_completeness NUMERIC DEFAULT 0,    -- 0-1, how much do we know

  -- lineage
  primary_source_slug TEXT REFERENCES sources(slug),
  source_record_id TEXT,
  confidence NUMERIC DEFAULT 0.5,

  -- ops
  tags TEXT[] DEFAULT '{}',
  notes TEXT,
  is_verified BOOLEAN DEFAULT false,      -- human confirmed
  is_archived BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

COMMENT ON COLUMN accounts.account_type IS 'property_manager | multifamily_manager | hoa_manager | general_contractor | architect | engineer | facility_manager | institutional_owner | private_owner | developer | insurance_broker | hospitality_group | restaurant_group | healthcare_system | education | government | utility | religious | competitor | other';

-- ============================================
-- PEOPLE: contacts at accounts
-- ============================================
CREATE TABLE people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES accounts(id) ON DELETE CASCADE,

  full_name TEXT NOT NULL,
  first_name TEXT,
  last_name TEXT,
  title TEXT,
  role_category TEXT,                     -- 'executive','facilities','operations','property_mgmt','procurement','finance','other'
  is_decision_maker BOOLEAN DEFAULT false,

  linkedin_url TEXT,
  bio TEXT,

  -- NOTE: deliberately no phone/email columns for now.
  -- We are not building a contact database. Names + titles + LinkedIn only.

  primary_source_slug TEXT REFERENCES sources(slug),
  source_url TEXT,
  confidence NUMERIC DEFAULT 0.5,
  is_verified BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ============================================
-- PROPERTIES: buildings (supporting evidence)
-- ============================================
CREATE TABLE properties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  address TEXT NOT NULL,
  normalized_address TEXT NOT NULL,       -- for dedup matching
  city TEXT,
  state TEXT,
  postal_code TEXT,
  county TEXT,
  county_fips TEXT,
  market_slug TEXT REFERENCES markets(slug),
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,

  building_name TEXT,
  property_type TEXT,                     -- office|retail|industrial|multifamily|hospitality|healthcare|self_storage|parking|mixed_use|education|religious|government|other
  property_subtype TEXT,

  building_sqft INTEGER,
  building_sqft_source TEXT,              -- 'assessor','listing','footprint_estimate','manual'
  footprint_sqft INTEGER,                 -- from building footprint data, NOT the same as building sqft
  lot_sqft INTEGER,
  stories INTEGER,
  units INTEGER,                          -- multifamily
  year_built INTEGER,
  year_renovated INTEGER,

  assessed_value NUMERIC,
  market_value NUMERIC,

  parcel_id TEXT,
  owner_name_raw TEXT,                    -- as it appears in source data
  owner_mailing_address TEXT,

  primary_source_slug TEXT REFERENCES sources(slug),
  source_record_id TEXT,
  confidence NUMERIC DEFAULT 0.5,
  is_verified BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),

  UNIQUE(primary_source_slug, source_record_id)
);

-- ============================================
-- ACCOUNT <-> PROPERTY relationships
-- ============================================
CREATE TABLE account_properties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  property_id UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL,             -- 'owns','manages','leases','built','designed','services','insures','occupies'
  start_date DATE,
  end_date DATE,
  source_slug TEXT REFERENCES sources(slug),
  confidence NUMERIC DEFAULT 0.5,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(account_id, property_id, relationship)
);

-- ============================================
-- SIGNALS: events that create sales timing
-- ============================================
CREATE TABLE signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  signal_type TEXT NOT NULL,              -- 'hail_event','building_permit','bid_opportunity','ownership_change','new_construction','company_news','job_posting','expansion'
  title TEXT NOT NULL,
  description TEXT,

  -- when
  occurred_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,                 -- bids have deadlines

  -- where
  market_slug TEXT REFERENCES markets(slug),
  state TEXT,
  county TEXT,
  city TEXT,
  postal_code TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  radius_miles NUMERIC,                   -- for area signals like hail

  -- what it's worth
  severity NUMERIC,                       -- normalized 0-1 urgency
  estimated_value NUMERIC,

  -- type-specific payload
  metadata JSONB DEFAULT '{}',            -- hail_size_inches, permit_type, naics_code, agency, etc

  url TEXT,
  source_slug TEXT REFERENCES sources(slug),
  source_record_id TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),

  UNIQUE(source_slug, source_record_id)
);

-- ============================================
-- SIGNAL <-> ACCOUNT / PROPERTY links
-- ============================================
CREATE TABLE signal_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id UUID NOT NULL REFERENCES signals(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  link_reason TEXT,                       -- 'contractor_on_permit','property_in_hail_zone','bid_issuer'
  confidence NUMERIC DEFAULT 0.5,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(signal_id, account_id)
);

CREATE TABLE signal_properties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id UUID NOT NULL REFERENCES signals(id) ON DELETE CASCADE,
  property_id UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  distance_miles NUMERIC,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(signal_id, property_id)
);

-- ============================================
-- USER LAYER: who's working what
-- ============================================
CREATE TABLE user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  company_name TEXT,
  role TEXT DEFAULT 'user',               -- 'admin','manager','rep','viewer'
  markets TEXT[] DEFAULT '{}',            -- which markets they can see
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Pipeline tracking: which accounts have been claimed/worked
CREATE TABLE account_activity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id),

  status TEXT NOT NULL DEFAULT 'new',     -- 'new','researching','contacted','meeting_set','proposal','won','lost','nurture','not_a_fit'
  assigned_to TEXT,

  first_touched_at TIMESTAMPTZ,
  last_touched_at TIMESTAMPTZ,
  next_action TEXT,
  next_action_date DATE,

  is_existing_customer BOOLEAN DEFAULT false,

  pushed_to_crm BOOLEAN DEFAULT false,
  pushed_to_crm_at TIMESTAMPTZ,
  crm_record_id TEXT,

  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(account_id, user_id)
);

-- ============================================
-- INGESTION LOG: track every run
-- ============================================
CREATE TABLE ingestion_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_slug TEXT REFERENCES sources(slug),
  market_slug TEXT REFERENCES markets(slug),
  started_at TIMESTAMPTZ DEFAULT now(),
  completed_at TIMESTAMPTZ,
  status TEXT,                            -- 'running','success','partial','failed'
  records_seen INTEGER DEFAULT 0,
  records_created INTEGER DEFAULT 0,
  records_updated INTEGER DEFAULT 0,
  records_skipped INTEGER DEFAULT 0,
  error_message TEXT,
  metadata JSONB DEFAULT '{}'
);

-- ============================================
-- INDEXES
-- ============================================
CREATE INDEX idx_accounts_market ON accounts(market_slug) WHERE is_archived = false;
CREATE INDEX idx_accounts_type ON accounts(account_type) WHERE is_archived = false;
CREATE INDEX idx_accounts_market_type ON accounts(market_slug, account_type) WHERE is_archived = false;
CREATE INDEX idx_accounts_normalized_name ON accounts(normalized_name);
CREATE INDEX idx_accounts_priority ON accounts(priority_score DESC) WHERE is_archived = false;
CREATE INDEX idx_accounts_city_state ON accounts(state, city);

CREATE INDEX idx_people_account ON people(account_id);
CREATE INDEX idx_people_decision_maker ON people(account_id) WHERE is_decision_maker = true;

CREATE INDEX idx_properties_market ON properties(market_slug);
CREATE INDEX idx_properties_type ON properties(property_type);
CREATE INDEX idx_properties_normalized_address ON properties(normalized_address);
CREATE INDEX idx_properties_coords ON properties(latitude, longitude);

CREATE INDEX idx_signals_type_date ON signals(signal_type, occurred_at DESC);
CREATE INDEX idx_signals_market_date ON signals(market_slug, occurred_at DESC);
CREATE INDEX idx_signals_coords ON signals(latitude, longitude);

CREATE INDEX idx_account_properties_account ON account_properties(account_id);
CREATE INDEX idx_account_properties_property ON account_properties(property_id);

CREATE INDEX idx_account_activity_user_status ON account_activity(user_id, status);

-- ============================================
-- updated_at MAINTENANCE
--
-- The updated_at columns default to now() on insert but would never change
-- again without this. On a platform whose whole premise is knowing how fresh
-- a fact is, a stale updated_at is worse than no column at all.
-- ============================================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounts_set_updated_at
  BEFORE UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER people_set_updated_at
  BEFORE UPDATE ON people
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER properties_set_updated_at
  BEFORE UPDATE ON properties
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER user_profiles_set_updated_at
  BEFORE UPDATE ON user_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER account_activity_set_updated_at
  BEFORE UPDATE ON account_activity
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================
-- RLS — USER-OWNED TABLES
-- ============================================
ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users read own profile" ON user_profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY "users update own profile" ON user_profiles FOR UPDATE USING (auth.uid() = id);

ALTER TABLE account_activity ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users manage own activity" ON account_activity FOR ALL USING (auth.uid() = user_id);

-- ============================================
-- RLS — INTEL TABLES (service-role only)
--
-- These tables are enabled with NO policies, which is deliberate and is what
-- makes "service-role only" actually true.
--
-- In Supabase every table in the public schema is published through PostgREST,
-- and anon/authenticated hold table grants by default. A table with RLS left
-- OFF is therefore readable and writable by anyone holding the anon key — and
-- the anon key ships inside the browser bundle. Leaving these unprotected would
-- publish the entire proprietary dataset to any visitor with devtools open.
--
-- RLS on + zero policies = deny-all for anon and authenticated, while
-- service_role bypasses RLS and retains full access.
--
-- Consequence for application code: you cannot read these tables with the
-- browser or per-user server client. Query them from a Route Handler that
-- authenticates the user first and then uses createAdminClient(). When a
-- market-scoped read policy is designed (user_profiles.markets is already there
-- for it), add it here and the app can query directly.
-- ============================================
ALTER TABLE markets            ENABLE ROW LEVEL SECURITY;
ALTER TABLE sources            ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE people             ENABLE ROW LEVEL SECURITY;
ALTER TABLE properties         ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE signals            ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_accounts    ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_properties  ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingestion_runs     ENABLE ROW LEVEL SECURITY;

-- ============================================
-- AUTO-CREATE PROFILE ON SIGNUP
--
-- search_path is pinned empty and names are schema-qualified: without that, a
-- SECURITY DEFINER function can be hijacked by a caller-controlled search_path.
-- ============================================
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.user_profiles (id, email)
  VALUES (NEW.id, NEW.email);
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_user();

-- ============================================
-- SEED: Denver market
-- ============================================
INSERT INTO markets (slug, name, state, counties, cities, zip_prefixes, center_lat, center_lng)
VALUES (
  'denver',
  'Denver Metro',
  'CO',
  ARRAY['Denver','Arapahoe','Jefferson','Adams','Douglas','Boulder','Broomfield'],
  ARRAY['Denver','Aurora','Lakewood','Thornton','Arvada','Westminster','Centennial','Boulder','Broomfield','Littleton','Englewood','Golden','Wheat Ridge','Northglenn','Commerce City','Parker','Castle Rock','Highlands Ranch','Greenwood Village','Lone Tree','Louisville','Lafayette','Superior','Erie','Brighton'],
  ARRAY['800','801','802','803','804','805'],
  39.7392,
  -104.9903
);
