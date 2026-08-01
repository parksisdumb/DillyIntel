import type { SupabaseClient } from "@supabase/supabase-js"
import { getServiceClient } from "./supabase"

/**
 * Market resolution for ingestion adapters.
 *
 * Every adapter must route addresses through resolveMarketOrThrow rather than
 * calling resolve_market() directly, so that the city-missing degradation is
 * counted instead of silently accepted.
 */

export type MarketResolutionStats = {
  /** Returned a market slug. */
  resolved: number
  /**
   * Resolved to a slug WITHOUT a city, so straddle-city overrides could not
   * fire. A subset of `resolved`, not a separate bucket — these records did not
   * error and may carry a plausible but wrong market.
   */
  degraded_no_city: number
  /** Returned NULL — outside covered markets. */
  unresolved: number
}

export function createMarketResolutionStats(): MarketResolutionStats {
  return { resolved: 0, degraded_no_city: 0, unresolved: 0 }
}

/**
 * Process-wide fallback counter, used when a caller passes no `stats`.
 *
 * Fine for the one-run-per-process shape ingestion scripts have. If a single
 * process ever drives multiple runs, pass an explicit `stats` object per run —
 * otherwise their counts merge and the per-run metadata is wrong.
 */
const defaultStats = createMarketResolutionStats()

export function getMarketResolutionStats(): Readonly<MarketResolutionStats> {
  return { ...defaultStats }
}

export function resetMarketResolutionStats(): void {
  defaultStats.resolved = 0
  defaultStats.degraded_no_city = 0
  defaultStats.unresolved = 0
}

/** Shape written to ingestion_runs.metadata. See the COMMENT on that column. */
export function marketResolutionMetadata(
  stats: MarketResolutionStats = defaultStats,
): { market_resolution: MarketResolutionStats } {
  return { market_resolution: { ...stats } }
}

function blank(v: string | null | undefined): boolean {
  return v === null || v === undefined || v.trim() === ""
}

/**
 * Memoised resolutions, keyed on the full input tuple.
 *
 * Bulk sources repeat the same (city, zip) thousands of times — a statewide
 * registry sweep is tens of thousands of records across a few hundred distinct
 * places — and without this every record costs a round trip.
 *
 * Safe because markets, market_city_overrides, and resolve_market() are static
 * for the life of a run. If a run ever edits market definitions mid-flight,
 * call clearMarketResolutionCache().
 *
 * Stats are still counted per CALL, not per cache miss, so the metadata
 * reflects records processed rather than lookups performed.
 */
const resolutionCache = new Map<string, string | null>()

export function clearMarketResolutionCache(): void {
  resolutionCache.clear()
}

export function marketResolutionCacheSize(): number {
  return resolutionCache.size
}

/**
 * One-time check that the caller can actually see the market tables.
 *
 * resolve_market() is a plain STABLE function, so it runs with the caller's
 * privileges. markets and market_city_overrides are RLS-denied to anon and
 * authenticated, which means a non-service-role client gets zero rows and the
 * function returns NULL for every address — a silent, total misroute that looks
 * exactly like "outside our markets". This turns that into a loud failure.
 */
const verifiedClients = new WeakSet<SupabaseClient>()
async function assertMarketTablesVisible(client: SupabaseClient): Promise<void> {
  // Tracked per client, not globally: a script holding both a service-role and
  // an anon client would otherwise have the anon one skip the check because the
  // service-role one already passed.
  if (verifiedClients.has(client)) return

  const { error, count } = await client
    .from("markets")
    .select("slug", { count: "exact", head: true })

  if (error) {
    throw new Error(`Cannot read markets: ${error.message}`)
  }
  if (!count) {
    throw new Error(
      "markets is empty or invisible to this client. resolve_market() runs with " +
        "caller privileges and every market table is RLS-denied to anon, so a " +
        "non-service-role key silently resolves every address to NULL. Use " +
        "getServiceClient().",
    )
  }
  verifiedClients.add(client)
}

export async function resolveMarketOrThrow(params: {
  county?: string | null
  city?: string | null
  postalCode?: string | null
  state?: string
  sourceSlug: string
  recordId: string
  /** Per-run counter. Omit to use the process-wide fallback. */
  stats?: MarketResolutionStats
  /** Override the client, mainly for tests. */
  client?: SupabaseClient
}): Promise<string | null> {
  const {
    county = null,
    city = null,
    postalCode = null,
    state = "CO",
    sourceSlug,
    recordId,
    stats = defaultStats,
    client = getServiceClient(),
  } = params

  await assertMarketTablesVisible(client)

  const cityMissing = blank(city)

  // A county with no city is the dangerous combination: county resolution is
  // authoritative, so it wins outright, and the override that would have
  // corrected a straddle city never runs.
  if (!blank(county) && cityMissing) {
    console.warn(
      `[${sourceSlug}:${recordId}] Market resolution degraded: city missing, ` +
        `straddle-city overrides cannot fire (county=${county}, postal=${postalCode ?? "null"})`,
    )
  }

  const cacheKey = [
    state,
    blank(county) ? "" : county!.trim().toUpperCase(),
    cityMissing ? "" : city!.trim().toUpperCase(),
    blank(postalCode) ? "" : postalCode!.trim().slice(0, 5),
  ].join("|")

  let market: string | null
  if (resolutionCache.has(cacheKey)) {
    market = resolutionCache.get(cacheKey) ?? null
  } else {
    const { data, error } = await client.rpc("resolve_market", {
      p_county: blank(county) ? null : county,
      p_city: cityMissing ? null : city,
      p_postal_code: blank(postalCode) ? null : postalCode,
      p_state: state,
    })

    if (error) {
      throw new Error(
        `[${sourceSlug}:${recordId}] resolve_market failed: ${error.message}`,
      )
    }
    market = (data as string | null) ?? null
    resolutionCache.set(cacheKey, market)
  }

  if (market === null) {
    stats.unresolved += 1
    return null
  }

  stats.resolved += 1
  if (cityMissing) stats.degraded_no_city += 1
  return market
}
