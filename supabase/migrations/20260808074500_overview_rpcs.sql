-- ============================================================================
-- Overview aggregates as SQL functions.
--
-- The alternative is pulling rows to the Node process and counting there, which
-- for 68,871 properties and 28,895 accounts means megabytes over the wire per
-- page load. These return single rows and keep the overview inside its 2s
-- budget. All are STABLE and read-only.
--
-- p_market NULL means "All Front Range".
-- ============================================================================

CREATE OR REPLACE FUNCTION overview_sqft(p_market TEXT DEFAULT NULL)
RETURNS BIGINT
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT COALESCE(sum(a.sqft_managed), 0)::bigint
  FROM public.accounts a
  WHERE a.is_archived = false
    AND (p_market IS NULL OR a.market_slug = p_market);
$$;

CREATE OR REPLACE FUNCTION overview_composition(p_market TEXT DEFAULT NULL)
RETURNS TABLE(account_type TEXT, n INTEGER, with_portfolio INTEGER)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT a.account_type,
         count(*)::int,
         count(*) FILTER (WHERE COALESCE(a.properties_managed_count,0) > 0)::int
  FROM public.accounts a
  WHERE a.is_archived = false
    AND (p_market IS NULL OR a.market_slug = p_market)
  GROUP BY a.account_type
  ORDER BY count(*) DESC;
$$;

/** Per-county property counts and how many are attributed to an account. */
CREATE OR REPLACE FUNCTION overview_coverage()
RETURNS TABLE(source TEXT, properties INTEGER, linked INTEGER)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT p.primary_source_slug,
         count(*)::int,
         count(*) FILTER (
           WHERE EXISTS (SELECT 1 FROM public.account_properties ap WHERE ap.property_id = p.id)
         )::int
  FROM public.properties p
  GROUP BY p.primary_source_slug;
$$;

CREATE OR REPLACE FUNCTION overview_completeness(p_market TEXT DEFAULT NULL)
RETURNS TABLE(band TEXT, n INTEGER)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT CASE
           WHEN a.data_completeness < 0.2 THEN '0.0-0.2'
           WHEN a.data_completeness < 0.4 THEN '0.2-0.4'
           WHEN a.data_completeness < 0.6 THEN '0.4-0.6'
           WHEN a.data_completeness < 0.8 THEN '0.6-0.8'
           ELSE '0.8-1.0'
         END,
         count(*)::int
  FROM public.accounts a
  WHERE a.is_archived = false
    AND (p_market IS NULL OR a.market_slug = p_market)
  GROUP BY 1 ORDER BY 1;
$$;

CREATE OR REPLACE FUNCTION overview_signal_totals(p_market TEXT DEFAULT NULL)
RETURNS JSON
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT json_build_object(
    'count', count(*)::int,
    'value', COALESCE(sum(s.estimated_value), 0)::bigint,
    'earliest', min(s.occurred_at),
    'latest', max(s.occurred_at)
  )
  FROM public.signals s
  WHERE (p_market IS NULL OR s.market_slug = p_market);
$$;

/** Distinct filter values for the accounts/properties sidebars. */
CREATE OR REPLACE FUNCTION filter_facets()
RETURNS JSON
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT json_build_object(
    'accountTypes', (
      SELECT json_agg(json_build_object('value', t, 'count', c) ORDER BY c DESC)
      FROM (SELECT account_type AS t, count(*)::int AS c FROM public.accounts
            WHERE is_archived = false GROUP BY 1) x
    ),
    'propertyTypes', (
      SELECT json_agg(json_build_object('value', t, 'count', c) ORDER BY c DESC)
      FROM (SELECT property_type AS t, count(*)::int AS c FROM public.properties
            WHERE property_type IS NOT NULL GROUP BY 1) y
    ),
    'propertySubtypes', (
      SELECT json_agg(json_build_object('value', t, 'count', c) ORDER BY c DESC)
      FROM (SELECT property_subtype AS t, count(*)::int AS c FROM public.properties
            WHERE property_subtype IS NOT NULL GROUP BY 1) z
    ),
    'counties', (
      SELECT json_agg(json_build_object('value', t, 'count', c) ORDER BY c DESC)
      FROM (SELECT county AS t, count(*)::int AS c FROM public.properties
            WHERE county IS NOT NULL GROUP BY 1) w
    ),
    'tags', (
      SELECT json_agg(json_build_object('value', t, 'count', c) ORDER BY c DESC)
      FROM (SELECT unnest(tags) AS t, count(*)::int AS c FROM public.accounts
            WHERE is_archived = false AND tags IS NOT NULL AND cardinality(tags) > 0
            GROUP BY 1) v
    ),
    'markets', (
      SELECT json_agg(json_build_object('slug', slug, 'name', name) ORDER BY sort_order)
      FROM public.markets WHERE is_active
    )
  );
$$;
