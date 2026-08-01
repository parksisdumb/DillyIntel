-- ============================================================================
-- Longmont moves to the Denver market, and ingestion_runs.metadata gains a
-- documented shape for resolution quality.
--
-- Longmont is Boulder County, and Boulder County is assigned to denver — every
-- other Boulder County city in the seed (Boulder, Louisville, Lafayette,
-- Superior, Erie) already resolves there. It is also in the Boulder MSA, which
-- is neither of the two MSAs that define the fort_collins market
-- ("Fort Collins, CO MSA + Greeley, CO MSA"). Leaving it in fort_collins split
-- one county across two markets — the pattern this override table exists to
-- prevent.
-- ============================================================================

UPDATE market_city_overrides
SET market_slug = 'denver',
    reason = 'Boulder County, Denver metro; Boulder MSA not Fort Collins MSA'
WHERE upper(city) = 'LONGMONT';

-- ============================================
-- INGESTION METADATA CONTRACT
--
-- metadata is schemaless JSONB by design, but resolution quality is read across
-- every adapter, so the shape is fixed here rather than rediscovered per script.
-- ============================================
COMMENT ON COLUMN ingestion_runs.metadata IS
'Free-form JSONB. Reserved keys:

  market_resolution: {
    resolved:          int,  -- returned a market slug
    degraded_no_city:  int,  -- resolved without a city, so straddle-city
                             -- overrides could not fire; the slug may be wrong
    unresolved:        int   -- returned NULL; outside covered markets
  }

degraded_no_city is the one to watch. Those records did not error and may carry
a plausible but incorrect market — a run with a high degraded count resolved
successfully and still misfiled data. Populate via marketResolutionMetadata()
in scripts/lib/market.ts.';
