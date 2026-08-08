import "server-only"

import type { SupabaseClient } from "@supabase/supabase-js"

/**
 * Overview payload, shared by the API route and the server-rendered page.
 *
 * One implementation so the two can never drift. The page calls it directly
 * (no HTTP hop, data arrives with the HTML); the route exists for client-side
 * refresh and for anything else that wants the same shape.
 */

export const MARKET_LABELS: Record<string, string> = {
  denver: "Denver Metro",
  colorado_springs: "Colorado Springs",
  fort_collins: "Fort Collins / Northern Colorado",
}

/** Counties we ingest, and the ones we knowingly do not. */
const COUNTY_COVERAGE = [
  { county: "Denver", market: "denver", source: "assessor_denver", status: "live" },
  { county: "Boulder", market: "denver", source: "assessor_boulder", status: "live" },
  { county: "Larimer", market: "fort_collins", source: "assessor_larimer", status: "live" },
  { county: "Adams", market: "denver", source: "assessor_adams", status: "live" },
  { county: "Arapahoe", market: "denver", source: "assessor_arapahoe", status: "live" },
  { county: "Jefferson", market: "denver", source: "assessor_jefferson", status: "live" },
  { county: "Douglas", market: "denver", source: "assessor_douglas", status: "live" },
  { county: "Broomfield", market: "denver", source: "assessor_broomfield", status: "live" },
  {
    county: "El Paso", market: "colorado_springs", source: null, status: "unavailable",
    note: "County parcel layer is geometry-only and statewide land-use is 100% blank for El Paso. Blocks this market.",
  },
  {
    county: "Weld", market: "fort_collins", source: null, status: "unavailable",
    note: "gis.weldgov.com does not resolve; no parcel layer found.",
  },
  {
    county: "Teller", market: "colorado_springs", source: null, status: "unavailable",
    note: "Nothing published on ArcGIS Online.",
  },
]

export type OverviewPayload = Awaited<ReturnType<typeof getOverview>>

export async function getOverview(admin: SupabaseClient, market: string | null) {
  const scoped = market && market !== "all" ? market : null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const withMarket = (q: any) => (scoped ? q.eq("market_slug", scoped) : q)

  const [
    accountsTotal, accountsWithPortfolio, propertiesTotal, sqftAgg,
    topAccounts, composition, coverageRows, completeness, signals, signalAgg,
  ] = await Promise.all([
    withMarket(admin.from("accounts").select("id", { count: "exact", head: true }).eq("is_archived", false)),
    withMarket(admin.from("accounts").select("id", { count: "exact", head: true }).eq("is_archived", false).gt("properties_managed_count", 0)),
    withMarket(admin.from("properties").select("id", { count: "exact", head: true })),
    admin.rpc("overview_sqft", { p_market: scoped }),
    withMarket(
      admin.from("accounts")
        .select("id,name,account_type,market_slug,properties_managed_count,sqft_managed,priority_score,score_portfolio,score_permit_activity,score_type_fit,score_frequency,score_reachability,address,city,phone,is_verified,tags")
        .eq("is_archived", false)
        .order("priority_score", { ascending: false })
        .order("properties_managed_count", { ascending: false })
        .limit(25),
    ),
    admin.rpc("overview_composition", { p_market: scoped }),
    admin.rpc("overview_coverage"),
    admin.rpc("overview_completeness", { p_market: scoped }),
    withMarket(
      admin.from("signals")
        .select("id,signal_type,title,occurred_at,estimated_value,city,metadata")
        .order("occurred_at", { ascending: false })
        .limit(30),
    ),
    admin.rpc("overview_signal_totals", { p_market: scoped }),
  ])

  const bySource = new Map<string, { properties: number; linked: number }>()
  for (const row of (coverageRows.data ?? []) as Array<{ source: string; properties: number; linked: number }>) {
    bySource.set(row.source, { properties: row.properties, linked: row.linked })
  }

  const coverage = COUNTY_COVERAGE
    .filter((c) => !scoped || c.market === scoped)
    .map((c) => ({
      county: c.county,
      status: c.status,
      note: "note" in c ? c.note : undefined,
      properties: c.source ? (bySource.get(c.source)?.properties ?? 0) : 0,
      linked: c.source ? (bySource.get(c.source)?.linked ?? 0) : 0,
    }))

  return {
    market: scoped,
    marketLabel: scoped ? (MARKET_LABELS[scoped] ?? scoped) : "All Front Range",
    kpis: {
      accounts: accountsTotal.count ?? 0,
      accountsWithPortfolio: accountsWithPortfolio.count ?? 0,
      properties: propertiesTotal.count ?? 0,
      sqft: Number((sqftAgg.data as unknown as number) ?? 0),
    },
    topAccounts: (topAccounts.data ?? []) as Array<Record<string, unknown>>,
    composition: (composition.data ?? []) as Array<{ account_type: string; n: number; with_portfolio: number }>,
    coverage,
    completeness: (completeness.data ?? []) as Array<{ band: string; n: number }>,
    signals: (signals.data ?? []) as Array<Record<string, unknown>>,
    signalTotals: (signalAgg.data as unknown as { count: number; value: number }) ?? { count: 0, value: 0 },
  }
}
