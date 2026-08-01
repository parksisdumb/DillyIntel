-- ============================================================================
-- Permit activity rollup on accounts.
--
-- Populated by the arcgis-permits adapter from the trailing 3 years of issued
-- commercial permits, aggregated per contractor. Derived data: an adapter run
-- overwrites it wholesale, so never hand-edit.
-- ============================================================================

ALTER TABLE accounts ADD COLUMN permit_count INTEGER DEFAULT 0;
ALTER TABLE accounts ADD COLUMN permit_valuation_total NUMERIC DEFAULT 0;
ALTER TABLE accounts ADD COLUMN last_permit_date DATE;

COMMENT ON COLUMN accounts.permit_count IS 'Derived. Permits attributed to this contractor in the adapter''s lookback window.';
COMMENT ON COLUMN accounts.permit_valuation_total IS 'Derived. Sum of VALUATION across those permits. Jurisdictions report valuation inconsistently, so treat as a relative signal, not a dollar figure.';
COMMENT ON COLUMN accounts.last_permit_date IS 'Derived. Most recent permit issue date attributed to this contractor.';

CREATE INDEX idx_accounts_permit_valuation
  ON accounts(permit_valuation_total DESC)
  WHERE is_archived = false;

CREATE INDEX idx_accounts_last_permit
  ON accounts(last_permit_date DESC)
  WHERE is_archived = false;
