import { multi, num, bool } from "./auth"

/**
 * Shared filter application for the accounts and properties list endpoints.
 *
 * Kept in one place so the table view, the CSV export, and the map all filter
 * identically — an export that disagrees with the table it came from is worse
 * than no export.
 */

export const ACCOUNT_SORTS = [
  "priority_score", "name", "account_type", "market_slug",
  "properties_managed_count", "sqft_managed", "data_completeness",
]

export const PROPERTY_SORTS = [
  "building_sqft", "assessed_value", "year_built", "address", "city", "county", "property_type",
]

/** Portfolio-size buckets shown in the UI as a slider. */
const PORTFOLIO_BANDS: Record<string, [number, number | null]> = {
  "1-5": [1, 5],
  "5-15": [5, 15],
  "15-40": [15, 40],
  "40-100": [40, 100],
  "100+": [100, null],
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyAccountFilters(q: any, url: URL): any {
  // Archived rows are merge losers and superseded duplicates — never surfaced.
  q = q.eq("is_archived", false)

  const markets = multi(url, "market")
  if (markets.length) q = q.in("market_slug", markets)

  const types = multi(url, "type")
  if (types.length) q = q.in("account_type", types)

  const tags = multi(url, "tag")
  if (tags.length) q = q.overlaps("tags", tags)

  const band = url.searchParams.get("portfolio")
  if (band && PORTFOLIO_BANDS[band]) {
    const [lo, hi] = PORTFOLIO_BANDS[band]
    q = q.gte("properties_managed_count", lo)
    if (hi !== null) q = q.lt("properties_managed_count", hi)
  }

  const minSqft = num(url, "minSqft")
  if (minSqft !== null) q = q.gte("sqft_managed", minSqft)
  const maxSqft = num(url, "maxSqft")
  if (maxSqft !== null) q = q.lte("sqft_managed", maxSqft)

  const minScore = num(url, "minScore")
  if (minScore !== null) q = q.gte("priority_score", minScore)
  const maxScore = num(url, "maxScore")
  if (maxScore !== null) q = q.lte("priority_score", maxScore)

  const minComplete = num(url, "minCompleteness")
  if (minComplete !== null) q = q.gte("data_completeness", minComplete)

  if (bool(url, "hasPhone")) q = q.not("phone", "is", null)
  if (bool(url, "hasWebsite")) q = q.not("website", "is", null)
  if (bool(url, "verified")) q = q.eq("is_verified", true)

  const search = url.searchParams.get("q")?.trim()
  // Escape PostgREST's pattern metacharacters so a search for "A&B" or a stray
  // comma cannot break out of the filter expression.
  if (search) q = q.ilike("name", `%${search.replace(/[%,()]/g, "")}%`)

  return q
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyPropertyFilters(q: any, url: URL): any {
  const markets = multi(url, "market")
  if (markets.length) q = q.in("market_slug", markets)

  const counties = multi(url, "county")
  if (counties.length) q = q.in("county", counties)

  const types = multi(url, "type")
  if (types.length) q = q.in("property_type", types)

  const subtypes = multi(url, "subtype")
  if (subtypes.length) q = q.in("property_subtype", subtypes)

  const minSqft = num(url, "minSqft")
  if (minSqft !== null) q = q.gte("building_sqft", minSqft)
  const maxSqft = num(url, "maxSqft")
  if (maxSqft !== null) q = q.lte("building_sqft", maxSqft)

  const minYear = num(url, "minYear")
  if (minYear !== null) q = q.gte("year_built", minYear)
  const maxYear = num(url, "maxYear")
  if (maxYear !== null) q = q.lte("year_built", maxYear)

  const minValue = num(url, "minValue")
  if (minValue !== null) q = q.gte("assessed_value", minValue)

  const search = url.searchParams.get("q")?.trim()
  if (search) q = q.ilike("address", `%${search.replace(/[%,()]/g, "")}%`)

  return q
}

/** Which filters are active, for the UI's filter chips. */
export function activeFilters(url: URL): Array<{ key: string; label: string }> {
  const out: Array<{ key: string; label: string }> = []
  for (const [key, value] of url.searchParams.entries()) {
    if (["page", "pageSize", "sort", "dir"].includes(key)) continue
    if (!value) continue
    out.push({ key, label: `${key}: ${value}` })
  }
  return out
}
