-- ============================================================================
-- Phase 6: saved lists, plus the indexes the UI needs to stay under budget.
-- ============================================================================

CREATE TABLE account_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE account_list_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id UUID NOT NULL REFERENCES account_lists(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(list_id, account_id)
);

CREATE INDEX idx_account_lists_user ON account_lists(user_id);
CREATE INDEX idx_list_members_list ON account_list_members(list_id);
CREATE INDEX idx_list_members_account ON account_list_members(account_id);

CREATE TRIGGER account_lists_set_updated_at
  BEFORE UPDATE ON account_lists
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Lists are user-owned, unlike the intel tables. Membership is reachable only
-- through a list the caller owns.
ALTER TABLE account_lists ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users manage own lists" ON account_lists FOR ALL USING (auth.uid() = user_id);

ALTER TABLE account_list_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users manage own list members" ON account_list_members FOR ALL
  USING (EXISTS (SELECT 1 FROM account_lists l WHERE l.id = list_id AND l.user_id = auth.uid()));

-- ============================================
-- UI INDEXES
--
-- Every list view sorts by priority_score after filtering by market and/or
-- type. Without composite indexes those become full scans over 26k accounts
-- and 68k properties on every keystroke of a filter.
-- ============================================

-- Accounts: the default sort is priority_score DESC within a market.
CREATE INDEX idx_accounts_market_score
  ON accounts(market_slug, priority_score DESC)
  WHERE is_archived = false;

CREATE INDEX idx_accounts_type_score
  ON accounts(account_type, priority_score DESC)
  WHERE is_archived = false;

-- Portfolio-size and completeness filters, both range-scanned.
CREATE INDEX idx_accounts_props
  ON accounts(properties_managed_count DESC)
  WHERE is_archived = false;

CREATE INDEX idx_accounts_completeness
  ON accounts(data_completeness DESC)
  WHERE is_archived = false;

-- Name search. gin_trgm_ops keeps ILIKE '%foo%' off a sequential scan.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX idx_accounts_name_trgm ON accounts USING gin (name gin_trgm_ops);

-- Properties: filtered by market + type, sorted by size or value.
CREATE INDEX idx_properties_market_type ON properties(market_slug, property_type);
CREATE INDEX idx_properties_county ON properties(county);
CREATE INDEX idx_properties_subtype ON properties(property_subtype) WHERE property_subtype IS NOT NULL;
CREATE INDEX idx_properties_sqft ON properties(building_sqft DESC) WHERE building_sqft IS NOT NULL;
CREATE INDEX idx_properties_value ON properties(assessed_value DESC) WHERE assessed_value IS NOT NULL;
CREATE INDEX idx_properties_year ON properties(year_built) WHERE year_built IS NOT NULL;

-- Map: bbox queries scan lat/lng together. The partial predicate keeps the
-- ~40% of parcels with no coordinates out of the index entirely.
CREATE INDEX idx_properties_bbox
  ON properties(latitude, longitude)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;

-- Join-heavy paths used by the account detail panel.
CREATE INDEX idx_account_properties_account_prop
  ON account_properties(account_id, property_id);

CREATE INDEX idx_signal_accounts_account
  ON signal_accounts(account_id);

COMMENT ON TABLE account_lists IS 'User-owned saved account lists. Unlike the intel tables these carry real RLS policies, since each user sees only their own.';
