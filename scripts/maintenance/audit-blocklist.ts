import { getServiceClient } from "../lib/supabase"
import { AUDIT_PATTERNS, AUDIT_EXCEPTIONS, isGovernmentOwner } from "../lib/government"

/**
 * Audit every blocklist pattern against the revised principle.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/audit-blocklist.ts
 *
 * Read-only. For each pattern: how many parcels it blocks, how much building
 * area those parcels hold, and five sample owners. A pattern blocking parcels
 * with substantial sqft is blocking buildings, not land — which the revised
 * principle says to keep.
 */

type Owner = { name: string; parcels: number; sqft: number }

async function main() {
  const supabase = getServiceClient()

  // Aggregate owners across all properties.
  const owners = new Map<string, Owner>()
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("properties").select("owner_name_raw,building_sqft")
      .not("owner_name_raw", "is", null)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan: ${error.message}`)
    if (!data?.length) break
    for (const p of data) {
      const n = String(p.owner_name_raw).toUpperCase()
      const o = owners.get(n) ?? { name: String(p.owner_name_raw), parcels: 0, sqft: 0 }
      o.parcels += 1
      o.sqft += Number(p.building_sqft ?? 0)
      owners.set(n, o)
    }
    if (data.length < PAGE) break
  }
  const all = [...owners.entries()]
  console.log(`${all.length} distinct owners across all properties\n`)

  console.log("=".repeat(100))
  console.log("PATTERN AUDIT — parcels blocked, sqft blocked, sample owners")
  console.log("=".repeat(100))

  for (const pat of AUDIT_PATTERNS) {
    // Owners this pattern catches that no exception rescues.
    const hit = all.filter(([n]) => pat.test(n) && !AUDIT_EXCEPTIONS.some((e) => e.test(n)))
    const parcels = hit.reduce((s, [, o]) => s + o.parcels, 0)
    const sqft = hit.reduce((s, [, o]) => s + o.sqft, 0)
    if (parcels === 0) { console.log(`\n${String(pat).padEnd(28)} blocks nothing`); continue }

    const top = hit.map(([, o]) => o).sort((a, b) => b.parcels - a.parcels).slice(0, 5)
    console.log(`\n${String(pat).padEnd(28)} ${String(parcels).padStart(6)} parcels  ${sqft.toLocaleString("en-US").padStart(14)} sqft  (${hit.length} owners)`)
    for (const o of top) {
      console.log(`     ${String(o.parcels).padStart(5)}p ${o.sqft.toLocaleString("en-US").padStart(12)}sf  ${o.name.slice(0, 56)}`)
    }
  }

  // What the exceptions rescue.
  console.log("\n" + "=".repeat(100))
  console.log("RESCUED BY EXCEPTIONS — owners a pattern would block but an exception keeps")
  console.log("=".repeat(100))
  const rescued = all
    .filter(([n]) => AUDIT_PATTERNS.some((p) => p.test(n)) && AUDIT_EXCEPTIONS.some((e) => e.test(n)))
    .map(([, o]) => o)
    .sort((a, b) => b.parcels - a.parcels)
  const rp = rescued.reduce((s, o) => s + o.parcels, 0)
  const rs = rescued.reduce((s, o) => s + o.sqft, 0)
  console.log(`${rescued.length} owners, ${rp} parcels, ${rs.toLocaleString("en-US")} sqft rescued\n`)
  rescued.slice(0, 15).forEach((o) =>
    console.log(`  ${String(o.parcels).padStart(5)}p ${o.sqft.toLocaleString("en-US").padStart(12)}sf  ${o.name.slice(0, 60)}`))

  // Totals under the current rule.
  const blocked = all.filter(([n]) => isGovernmentOwner(n))
  const bp = blocked.reduce((s, [, o]) => s + o.parcels, 0)
  const bs = blocked.reduce((s, [, o]) => s + o.sqft, 0)
  console.log("\n" + "=".repeat(100))
  console.log(`TOTAL BLOCKED: ${blocked.length} owners, ${bp} parcels, ${bs.toLocaleString("en-US")} sqft`)

  // Blocked owners holding real building area — candidates to narrow further.
  const buildingHeavy = blocked.map(([, o]) => o).filter((o) => o.sqft > 100000)
    .sort((a, b) => b.sqft - a.sqft)
  console.log(`\n⚠ BLOCKED BUT HOLDING >100k SQFT — do these own roofs? (${buildingHeavy.length})`)
  buildingHeavy.slice(0, 20).forEach((o) =>
    console.log(`  ${String(o.parcels).padStart(5)}p ${o.sqft.toLocaleString("en-US").padStart(12)}sf  ${o.name.slice(0, 60)}`))
}

main().catch((e) => { console.error(e); process.exit(1) })
