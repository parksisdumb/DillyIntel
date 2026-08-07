import { getServiceClient } from "../lib/supabase"
import { normalizeName } from "../lib/normalize"
import { buildMatchIndex, findAccountMatch, isAmbiguous } from "../lib/match"
import { isGovernmentOwner } from "../lib/government"

/**
 * Link commercial properties to accounts by owner-of-record.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/link-properties.ts [--confirm]
 *
 * Runs owner_name_raw through the full cascade (exact -> alias -> core -> token
 * overlap). Government owners are excluded outright: they own real roofs but
 * are not prospects, and letting "TOWN OF PARKER" match would bolt hundreds of
 * parcels onto whatever account shares a token with it.
 */

async function main() {
  const confirm = process.argv.includes("--confirm")
  const supabase = getServiceClient()

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "link-properties", confirm } })
    .select("id").single()
  const runId = run?.id as string | undefined

  console.log("building match index...")
  await buildMatchIndex(supabase)

  const PAGE = 1000
  const ownerCache = new Map<string, string | null>()
  const perCounty: Record<string, { seen: number; gov: number; matched: number; ambiguous: number }> = {}
  const links: Array<{ account_id: string; property_id: string; relationship: string; source_slug: string; confidence: number }> = []
  const matchLevels: Record<string, number> = {}
  let scanned = 0

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("properties")
      .select("id,owner_name_raw,city,county,primary_source_slug")
      .not("owner_name_raw", "is", null)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan: ${error.message}`)
    if (!data?.length) break

    for (const p of data) {
      scanned += 1
      const county = String(p.county ?? "unknown")
      perCounty[county] ??= { seen: 0, gov: 0, matched: 0, ambiguous: 0 }
      perCounty[county].seen += 1

      const owner = String(p.owner_name_raw)
      if (isGovernmentOwner(owner)) { perCounty[county].gov += 1; continue }

      const key = normalizeName(owner)
      let accountId: string | null
      if (ownerCache.has(key)) {
        accountId = ownerCache.get(key) ?? null
      } else {
        const m = await findAccountMatch(supabase, owner, String(p.city ?? "") || null, "CO")
        if (isAmbiguous(m)) { perCounty[county].ambiguous += 1; accountId = null }
        else {
          accountId = m?.accountId ?? null
          if (m) matchLevels[m.matchLevel] = (matchLevels[m.matchLevel] ?? 0) + 1
        }
        ownerCache.set(key, accountId)
      }
      if (!accountId) continue

      perCounty[county].matched += 1
      links.push({
        account_id: accountId,
        property_id: p.id as string,
        relationship: "owns",
        source_slug: String(p.primary_source_slug ?? "county_assessor"),
        confidence: 0.85,
      })
    }
    if (scanned % 10000 < PAGE) console.log(`  ...${scanned} scanned, ${links.length} linkable`)
    if (data.length < PAGE) break
  }

  console.log(`\nscanned ${scanned} properties; ${ownerCache.size} distinct owners; ${links.length} links`)
  console.log("match levels:", JSON.stringify(matchLevels))
  console.log("\nper county (seen / government-skipped / matched / ambiguous):")
  for (const [c, s] of Object.entries(perCounty).sort((a, b) => b[1].seen - a[1].seen)) {
    const rate = s.seen ? ((100 * s.matched) / s.seen).toFixed(1) : "0"
    console.log(`  ${c.padEnd(12)} ${String(s.seen).padStart(7)} / ${String(s.gov).padStart(6)} / ${String(s.matched).padStart(6)} / ${String(s.ambiguous).padStart(5)}   ${rate}%`)
  }

  if (!confirm) { console.log("\nREPORT ONLY — re-run with --confirm to write links."); return }

  let written = 0
  const errors: string[] = []
  for (let i = 0; i < links.length; i += 500) {
    const batch = links.slice(i, i + 500)
    const { error } = await supabase
      .from("account_properties")
      .upsert(batch, { onConflict: "account_id,property_id,relationship" })
    if (error) errors.push(`batch @${i}: ${error.message}`)
    else written += batch.length
  }
  console.log(`\nwrote ${written} links, ${errors.length} errors`)
  errors.slice(0, 5).forEach((e) => console.log(`  - ${e}`))

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(),
      status: errors.length ? "partial" : "success",
      records_seen: scanned, records_created: written,
      metadata: { job: "link-properties", per_county: perCounty, match_levels: matchLevels, distinct_owners: ownerCache.size },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
