-- ============================================================================
-- DillyIntel v2 — Phase 4: permit work-type, portfolio claims, scoring components
--
-- WHY THERE IS NO roofing_permit_count COLUMN
--
-- Diagnostics on 2026-08-04 established that Denver publishes no permit work
-- description anywhere:
--   - CLASS has 15 coarse values (Alteration/Tenant Finish 33,606; New Building
--     2,690; Repair/Replace 2,539; ...). None name roofing.
--   - The layer has no description field, and the residential permit layer has
--     a byte-identical schema.
--   - STAT_CODE_1/2/3 are opaque numeric codes with no published lookup.
--   - All 1,244 services in Denver's ArcGIS org were enumerated; these are the
--     only construction-permit layers.
--   - Fort Collins' Socrata portal returns 503; Colorado Springs publishes none.
--
-- Naming a column roofing_permit_count and filling it with Repair/Replace would
-- put a confident label on an inference the source cannot support — precisely
-- the failure the scoring model is meant to avoid. Repair activity IS captured,
-- under its own name, and the score uses permit FREQUENCY, which already fixes
-- the ranking inversion where one $300M tower outranked forty small jobs.
-- ============================================================================

-- ============================================
-- 1. PERMIT ACTIVITY (counts, not dollars)
-- ============================================
ALTER TABLE accounts ADD COLUMN total_permit_count INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN permit_count_12mo INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN repair_permit_count INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN repair_permit_count_12mo INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN permit_frequency_score NUMERIC DEFAULT 0;

COMMENT ON COLUMN accounts.repair_permit_count IS 'Permits classified work_type=repair_replace. This is repair of ANY kind — roof, facade, structural, mechanical. It is NOT a roofing count; Denver publishes nothing that isolates roofing.';
COMMENT ON COLUMN accounts.permit_count_12mo IS 'Permits in the trailing 12 months. Frequency, not dollars: recurring small jobs indicate maintenance spend, which one large ground-up project does not.';

-- ============================================
-- 2. PORTFOLIO CLAIMS (website enrichment)
--
-- Every claim keeps the raw sentence and the URL it came from, so a number can
-- always be traced back and disputed.
-- ============================================
CREATE TABLE account_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  claim_type TEXT NOT NULL,          -- 'sqft_managed','properties_managed','units_managed','employee_count','year_founded'
  claim_value NUMERIC,
  claim_text TEXT,                   -- the raw sentence we matched
  source_url TEXT,
  extracted_at TIMESTAMPTZ DEFAULT now(),
  confidence NUMERIC DEFAULT 0.7,
  is_verified BOOLEAN DEFAULT false
);

CREATE INDEX idx_account_claims_account ON account_claims(account_id);
CREATE INDEX idx_account_claims_type ON account_claims(claim_type);

ALTER TABLE account_claims ENABLE ROW LEVEL SECURITY;

-- ============================================
-- 3. SCORE COMPONENTS
--
-- Stored so the UI can answer "why is this account ranked here" without
-- recomputing. score_permit_activity replaces the brief's
-- score_roofing_signal: the component measures permit frequency, and calling
-- it roofing would misdescribe it.
-- ============================================
ALTER TABLE accounts ADD COLUMN score_portfolio NUMERIC DEFAULT 0;
ALTER TABLE accounts ADD COLUMN score_permit_activity NUMERIC DEFAULT 0;
ALTER TABLE accounts ADD COLUMN score_type_fit NUMERIC DEFAULT 0;
ALTER TABLE accounts ADD COLUMN score_frequency NUMERIC DEFAULT 0;
ALTER TABLE accounts ADD COLUMN score_reachability NUMERIC DEFAULT 0;

-- ============================================
-- 4. PROPERTY LINKAGE SUPPORT
-- ============================================
CREATE INDEX IF NOT EXISTS idx_properties_parcel ON properties(parcel_id);
CREATE INDEX IF NOT EXISTS idx_account_properties_rel ON account_properties(relationship);
