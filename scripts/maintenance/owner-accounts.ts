import { getServiceClient } from "../lib/supabase"
import { normalizeName } from "../lib/normalize"
import { isGovernmentOwner, publicEntityTag } from "../lib/government"

/**
 * Create accounts from ownership records, and detect mailing-address portfolios.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/owner-accounts.ts [--confirm]
 *
 * An owner holding several commercial parcels is evidenced by property records
 * — a far stronger signal than the name-pattern keyword group retired in
 * Phase 3, which matched "…CAPITAL" and produced 3,944 shell LLCs with nothing
 * behind them.
 *
 *   3-14 parcels  -> private_owner
 *   15+ parcels   -> institutional_owner
 *   government    -> account_type 'government', flagged not skipped
 *
 * Then: 3+ distinct owner names sharing one mailing address is a portfolio
 * under common control. The shared address becomes a parent account and the
 * LLCs become children via parent_account_id.
 */

const MIN_PARCELS = 3
const INSTITUTIONAL_AT = 15
const PORTFOLIO_MIN_OWNERS = 3

/** A bare personal name — "SMITH,JOHN A" or "JOHN SMITH" with no business suffix. */
function looksLikeIndividual(name: string): boolean {
  const n = (name ?? "").toUpperCase().trim()
  if (/\b(LLC|INC|CORP|LP|LLP|LLLP|TRUST|COMPANY|CO|PARTNERS|PROPERTIES|HOLDINGS|GROUP|ASSOCIATION|CHURCH|FOUNDATION|MINISTRIES|UNIVERSITY|COLLEGE|HOSPITAL|BANK|FUND|VENTURES|INVESTMENTS|REALTY|ENTERPRISES)\b/.test(n)) {
    return false
  }
  // "LAST,FIRST" or "LAST,FIRST M" — the assessor's personal-name convention.
  if (/^[A-Z' -]+,\s*[A-Z][A-Z' .]*$/.test(n)) return true
  const words = n.split(/\s+/).filter(Boolean)
  return words.length >= 2 && words.length <= 3 && !/\d/.test(n)
}

type OwnerCluster = {
  normalized: string
  displayName: string
  parcels: string[]
  sqft: number
  cities: Record<string, number>
  markets: Record<string, number>
  mailing: Record<string, number>
  county: string
  sourceSlug: string
}

function topKey(counts: Record<string, number>): string | null {
  const e = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  return e ? e[0] : null
}

async function main() {
  const confirm = process.argv.includes("--confirm")
  const supabase = getServiceClient()

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "owner-accounts", confirm } })
    .select("id").single()
  const runId = run?.id as string | undefined

  // Unlinked commercial properties only — anything already attached to an
  // account is represented.
  const linked = new Set<string>()
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("account_properties").select("property_id")
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`linked scan: ${error.message}`)
    if (!data?.length) break
    for (const r of data) linked.add(String(r.property_id))
    if (data.length < PAGE) break
  }
  console.log(`${linked.size} properties already linked`)

  const clusters = new Map<string, OwnerCluster>()
  let scanned = 0
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("properties")
      .select("id,owner_name_raw,owner_mailing_address,building_sqft,city,market_slug,county,primary_source_slug")
      .not("owner_name_raw", "is", null)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan: ${error.message}`)
    if (!data?.length) break

    for (const p of data) {
      scanned += 1
      if (linked.has(String(p.id))) continue
      const owner = String(p.owner_name_raw)
      const key = normalizeName(owner)
      if (!key) continue

      const c = clusters.get(key) ?? {
        normalized: key, displayName: owner, parcels: [], sqft: 0,
        cities: {}, markets: {}, mailing: {},
        county: String(p.county ?? ""), sourceSlug: String(p.primary_source_slug ?? "county_assessor"),
      }
      c.parcels.push(String(p.id))
      c.sqft += Number(p.building_sqft ?? 0)
      if (p.city) c.cities[String(p.city)] = (c.cities[String(p.city)] ?? 0) + 1
      if (p.market_slug) c.markets[String(p.market_slug)] = (c.markets[String(p.market_slug)] ?? 0) + 1
      if (p.owner_mailing_address) c.mailing[String(p.owner_mailing_address)] = (c.mailing[String(p.owner_mailing_address)] ?? 0) + 1
      clusters.set(key, c)
    }
    if (data.length < PAGE) break
  }
  console.log(`scanned ${scanned} properties -> ${clusters.size} distinct unlinked owners`)

  const qualifying = [...clusters.values()].filter((c) => {
    if (c.parcels.length < MIN_PARCELS) return false
    // Individuals need a bigger portfolio before they're worth an account.
    if (looksLikeIndividual(c.displayName) && c.parcels.length < 5) return false
    return true
  })

  const gov = qualifying.filter((c) => isGovernmentOwner(c.displayName))
  const commercial = qualifying.filter((c) => !isGovernmentOwner(c.displayName))
  console.log(`${qualifying.length} owners with ${MIN_PARCELS}+ parcels: ${commercial.length} commercial, ${gov.length} government`)

  // Mailing-address portfolios: 3+ distinct owner names at one address.
  const byMailing = new Map<string, OwnerCluster[]>()
  for (const c of commercial) {
    const m = topKey(c.mailing)
    if (!m) continue
    const arr = byMailing.get(m) ?? []
    arr.push(c)
    byMailing.set(m, arr)
  }
  const portfolios = [...byMailing.entries()]
    .filter(([, list]) => list.length >= PORTFOLIO_MIN_OWNERS)
    .sort((a, b) => b[1].reduce((s, c) => s + c.parcels.length, 0) - a[1].reduce((s, c) => s + c.parcels.length, 0))
  console.log(`${portfolios.length} mailing-address portfolios (${PORTFOLIO_MIN_OWNERS}+ owners sharing an address)`)

  console.log("\ntop 20 owner clusters by parcel count:")
  ;[...commercial].sort((a, b) => b.parcels.length - a.parcels.length).slice(0, 20)
    .forEach((c) => console.log(`  ${String(c.parcels.length).padStart(4)}  ${c.displayName.slice(0, 46).padEnd(46)} ${topKey(c.cities) ?? ""}`))

  console.log("\ntop 20 mailing-address portfolios:")
  portfolios.slice(0, 20).forEach(([addr, list]) => {
    const parcels = list.reduce((s, c) => s + c.parcels.length, 0)
    console.log(`  ${String(list.length).padStart(3)} owners / ${String(parcels).padStart(4)} parcels  ${addr.slice(0, 58)}`)
  })

  if (!confirm) { console.log("\nREPORT ONLY — re-run with --confirm to create accounts."); return }

  // ---- create accounts ----------------------------------------------------
  let created = 0
  let linksWritten = 0
  const idByNormalized = new Map<string, string>()

  // Existing normalized names, so a re-run reuses accounts instead of
  // duplicating them. accounts has no unique constraint on normalized_name, so
  // a bare insert would silently create a second copy — and the unstable-paging
  // bug means this job genuinely does need re-running.
  const existingByNorm = new Map<string, string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("accounts").select("id,normalized_name").order("id").range(from, from + PAGE - 1)
    if (error) throw new Error(`existing scan: ${error.message}`)
    if (!data?.length) break
    for (const a of data) existingByNorm.set(String(a.normalized_name), a.id as string)
    if (data.length < PAGE) break
  }

  const toCreate = [...commercial, ...gov]
  for (const c of toCreate) {
    const already = existingByNorm.get(c.normalized)
    if (already) {
      idByNormalized.set(c.normalized, already)
      for (let i = 0; i < c.parcels.length; i += 500) {
        const batch = c.parcels.slice(i, i + 500).map((pid) => ({
          account_id: already, property_id: pid, relationship: "owns",
          source_slug: c.sourceSlug, confidence: 0.85,
        }))
        const { error: le } = await supabase.from("account_properties")
          .upsert(batch, { onConflict: "account_id,property_id,relationship" })
        if (!le) linksWritten += batch.length
      }
      continue
    }
    const isGov = isGovernmentOwner(c.displayName)
    const type = isGov ? "government" : c.parcels.length >= INSTITUTIONAL_AT ? "institutional_owner" : "private_owner"
    const market = topKey(c.markets)
    const mailing = topKey(c.mailing)

    const { data: acct, error } = await supabase
      .from("accounts")
      .insert({
        name: c.displayName,
        normalized_name: c.normalized,
        account_type: type,
        address: mailing, city: topKey(c.cities), state: "CO",
        county: c.county, market_slug: market, region_slug: "colorado_front_range",
        properties_managed_count: c.parcels.length,
        sqft_managed: c.sqft || null,
        primary_source_slug: c.sourceSlug,
        contributing_sources: [c.sourceSlug],
        source_record_id: c.normalized,
        confidence: 0.85,
        is_verified: false,
        // Public bodies kept per the revised principle are tagged so reps can
        // filter public-bid work by choice rather than by omission.
        tags: publicEntityTag(c.displayName) ? [publicEntityTag(c.displayName) as string] : [],
      })
      .select("id").single()
    if (error) { if (!error.message.includes("duplicate")) console.log(`  create ${c.displayName}: ${error.message}`); continue }

    idByNormalized.set(c.normalized, acct.id as string)
    created += 1

    for (let i = 0; i < c.parcels.length; i += 500) {
      const batch = c.parcels.slice(i, i + 500).map((pid) => ({
        account_id: acct.id, property_id: pid, relationship: "owns",
        source_slug: c.sourceSlug, confidence: 0.85,
      }))
      const { error: le } = await supabase.from("account_properties").upsert(batch, { onConflict: "account_id,property_id,relationship" })
      if (!le) linksWritten += batch.length
    }
    if (created % 200 === 0) console.log(`  ...${created} accounts created`)
  }
  console.log(`\ncreated ${created} accounts, wrote ${linksWritten} links`)

  // ---- parent accounts for mailing-address portfolios ---------------------
  let parents = 0
  let childrenLinked = 0
  for (const [addr, list] of portfolios) {
    const childIds = list.map((c) => idByNormalized.get(c.normalized)).filter(Boolean) as string[]
    if (childIds.length < PORTFOLIO_MIN_OWNERS) continue

    const totalParcels = list.reduce((s, c) => s + c.parcels.length, 0)
    const totalSqft = list.reduce((s, c) => s + c.sqft, 0)
    const parentName = `Portfolio @ ${addr.slice(0, 80)}`
    const parentNorm = normalizeName(parentName)

    const { data: parent, error } = await supabase
      .from("accounts")
      .insert({
        name: parentName, normalized_name: parentNorm,
        account_type: totalParcels >= INSTITUTIONAL_AT ? "institutional_owner" : "private_owner",
        address: addr, state: "CO", region_slug: "colorado_front_range",
        market_slug: topKey(list[0].markets),
        properties_managed_count: totalParcels, sqft_managed: totalSqft || null,
        notes: `Mailing-address portfolio: ${childIds.length} owner entities share this address.`,
        primary_source_slug: list[0].sourceSlug, contributing_sources: [list[0].sourceSlug],
        source_record_id: `portfolio:${parentNorm}`,
        confidence: 0.75, is_verified: false,
      })
      .select("id").single()
    if (error) continue
    parents += 1

    for (const cid of childIds) {
      const { error: ue } = await supabase.from("accounts").update({ parent_account_id: parent.id }).eq("id", cid)
      if (!ue) childrenLinked += 1
    }
    if (parents % 50 === 0) console.log(`  ...${parents} portfolios`)
  }
  console.log(`created ${parents} portfolio parents, linked ${childrenLinked} children`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_seen: scanned, records_created: created,
      metadata: {
        job: "owner-accounts", distinct_owners: clusters.size,
        qualifying: qualifying.length, commercial: commercial.length, government: gov.length,
        accounts_created: created, links_written: linksWritten,
        portfolios_detected: portfolios.length, portfolio_parents: parents, children_linked: childrenLinked,
      },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
