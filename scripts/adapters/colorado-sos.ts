import type { SupabaseClient } from "@supabase/supabase-js"
import type { AdapterResult, RunContext, SourceAdapter } from "../lib/adapter"
import { emptyResult, fetchJsonWithRetry, normalizeName, sleep } from "../lib/adapter"
import { resolveMarketOrThrow } from "../lib/market"

/**
 * Colorado Secretary of State business registry (SODA / Socrata).
 *
 * The registry proves a company exists and is in good standing. It carries no
 * industry codes, so account_type is inferred from name keywords — which is
 * why every row lands at confidence 0.6 and is_verified stays false. A
 * hand-seeded account always outranks this.
 */

const ENDPOINT = "https://data.colorado.gov/resource/4ykn-tg5h.json"
const SOURCE_SLUG = "colorado_sos"
const PAGE_SIZE = 1000
const RATE_LIMIT_MS = 200

/**
 * Keyword groups in PRECEDENCE ORDER — the first group a name matches wins.
 *
 * Ordering matters: "SUMMIT PROPERTY MANAGEMENT LLC" contains both "PROPERTY
 * MANAGEMENT" and "PROPERTIES"-adjacent noise, and must classify as a property
 * manager rather than a generic private owner.
 */
const KEYWORD_GROUPS: Array<{ accountType: string; keywords: string[]; maxRecords?: number }> = [
  { accountType: "property_manager", keywords: ["PROPERTY MANAGEMENT", "PROPERTY MGMT", "REALTY MANAGEMENT", "REAL ESTATE MANAGEMENT", "ASSET MANAGEMENT", "BUILDING MANAGEMENT"] },
  { accountType: "multifamily_manager", keywords: ["APARTMENT", "MULTIFAMILY", "MULTI-FAMILY", "RESIDENTIAL MANAGEMENT"] },
  { accountType: "hoa_manager", keywords: ["HOA MANAGEMENT", "COMMUNITY MANAGEMENT", "ASSOCIATION MANAGEMENT", "COMMUNITY ASSOCIATION"] },
  // Highest-signal group for roofing: raised ceiling so we take essentially all
  // 12,284 rather than the first third.
  { accountType: "general_contractor", keywords: ["CONSTRUCTION", "CONTRACTING", "CONTRACTORS", "BUILDERS", "CONSTRUCTORS"], maxRecords: 15000 },
  { accountType: "architect", keywords: ["ARCHITECT", "ARCHITECTURE"] },
  { accountType: "engineer", keywords: ["ENGINEERING", "ENGINEERS"] },
  { accountType: "facility_manager", keywords: ["FACILITIES", "FACILITY MANAGEMENT", "BUILDING SERVICES", "JANITORIAL", "BUILDING MAINTENANCE"] },
  { accountType: "insurance_broker", keywords: ["INSURANCE", "RISK MANAGEMENT", "SURETY"] },
  { accountType: "hospitality_group", keywords: ["HOTEL", "HOSPITALITY", "LODGING", "RESORT"] },
  { accountType: "restaurant_group", keywords: ["RESTAURANT GROUP", "RESTAURANT MANAGEMENT", "FOOD SERVICE"] },
  { accountType: "developer", keywords: ["DEVELOPMENT", "DEVELOPERS"] },
  // private_owner was REMOVED in Phase 3.
  //
  // Its keywords (PROPERTIES, REALTY, HOLDINGS, INVESTMENTS, CAPITAL, VENTURES)
  // matched ~59k Good Standing entities — 69% of the whole corpus — and
  // produced 3,944 accounts that were overwhelmingly shell LLCs with a
  // registered-agent address and no commercial roof behind them. The group cost
  // more in noise than it returned in prospects. Real property owners are
  // reached through permits, assessor records, and the manual seed instead.
]

/** Default per-group fetch ceiling; a group may raise its own via maxRecords. */
const DEFAULT_MAX_PER_GROUP = Number(process.env.SOS_MAX_PER_GROUP ?? 4000)

/**
 * Zip prefilter is the UNION of all three markets (80x), not the running
 * market's own prefixes.
 *
 * Filtering by one market's prefixes would lose exactly the straddle cities the
 * override table exists for: Longmont is 805 but resolves to denver, so a
 * denver run prefiltered to 800-804 would never see it, and the fort_collins
 * run would discard it. Fetch the union, resolve precisely, keep what matches.
 */
const ZIP_PREFILTER = "principalzipcode like '80%'"

type SosRecord = {
  entityid?: string
  entityname?: string
  principaladdress1?: string
  principalcity?: string
  principalstate?: string
  principalzipcode?: string
  entitystatus?: string
  entitytype?: string
  entityformdate?: string
  agentfirstname?: string
  agentlastname?: string
  agentorganizationname?: string
  agentprincipaladdress1?: string
  agentprincipalcity?: string
  agentprincipalstate?: string
  agentprincipalzipcode?: string
}

type Candidate = {
  normalized: string
  accountType: string
  record: SosRecord
  marketSlug: string
}

function buildWhere(keywords: string[]): string {
  const ors = keywords.map((k) => `upper(entityname) like '%${k}%'`).join(" OR ")
  return `entitystatus='Good Standing' AND principalstate='CO' AND ${ZIP_PREFILTER} AND (${ors})`
}

async function countGroup(keywords: string[]): Promise<number> {
  const url = `${ENDPOINT}?$select=count(*)&$where=${encodeURIComponent(buildWhere(keywords))}`
  const rows = await fetchJsonWithRetry<Array<{ count: string }>>(url, { label: "sos count" })
  return Number(rows?.[0]?.count ?? 0)
}

function agentName(r: SosRecord): string | null {
  if (r.agentorganizationname) return r.agentorganizationname
  const parts = [r.agentfirstname, r.agentlastname].filter(Boolean)
  return parts.length ? parts.join(" ") : null
}

function agentAddress(r: SosRecord): string | null {
  const parts = [r.agentprincipaladdress1, r.agentprincipalcity, r.agentprincipalstate, r.agentprincipalzipcode]
    .filter(Boolean)
  return parts.length ? parts.join(", ") : null
}

function formationDate(r: SosRecord): string | null {
  if (!r.entityformdate) return null
  const d = new Date(r.entityformdate)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

export const coloradoSosAdapter: SourceAdapter = {
  slug: SOURCE_SLUG,
  name: "Colorado Secretary of State — business registry",
  sourceType: "state_registry",
  supportedMarkets: ["denver", "colorado_springs", "fort_collins"],

  async run(ctx: RunContext): Promise<AdapterResult> {
    const result = { ...emptyResult(), metadata: {} as Record<string, unknown> }
    const maxPerGroup = DEFAULT_MAX_PER_GROUP

    // First group to claim a name wins — this is the type precedence rule.
    const candidates = new Map<string, Candidate>()
    const groupStats: Record<string, { available: number; fetched: number; kept: number; capped: boolean }> = {}

    for (const group of KEYWORD_GROUPS) {
      const groupMax = group.maxRecords ?? maxPerGroup
      const available = await countGroup(group.keywords)
      const budget = Math.min(available, groupMax)
      let fetched = 0
      let kept = 0

      ctx.log(`[${group.accountType}] ${available} available, fetching up to ${budget}`)

      for (let offset = 0; offset < budget; offset += PAGE_SIZE) {
        const url =
          `${ENDPOINT}?$where=${encodeURIComponent(buildWhere(group.keywords))}` +
          `&$limit=${Math.min(PAGE_SIZE, budget - offset)}&$offset=${offset}&$order=entityid`
        const page = await fetchJsonWithRetry<SosRecord[]>(url, { label: `sos ${group.accountType}` })
        if (!page.length) break

        for (const rec of page) {
          fetched += 1
          result.seen += 1
          if (!rec.entityname) { result.skipped += 1; continue }

          const normalized = normalizeName(rec.entityname)
          if (!normalized) { result.skipped += 1; continue }
          if (candidates.has(normalized)) { result.skipped += 1; continue }

          // ALWAYS pass city — straddle-city overrides cannot fire without it.
          const market = await resolveMarketOrThrow({
            county: null,
            city: rec.principalcity ?? null,
            postalCode: rec.principalzipcode ?? null,
            state: "CO",
            sourceSlug: SOURCE_SLUG,
            recordId: rec.entityid ?? rec.entityname,
          })

          if (market !== ctx.marketSlug) { result.skipped += 1; continue }

          candidates.set(normalized, { normalized, accountType: group.accountType, record: rec, marketSlug: market })
          kept += 1
        }

        if (fetched % PAGE_SIZE === 0) {
          ctx.log(`  ...${fetched}/${budget} fetched, ${kept} in ${ctx.marketSlug}`)
        }
        await sleep(RATE_LIMIT_MS)
      }

      groupStats[group.accountType] = {
        available,
        fetched,
        kept,
        capped: available > groupMax,
      }
      if (available > groupMax) {
        ctx.log(`  CAPPED: ${group.accountType} had ${available}, took ${budget} (cap ${groupMax})`)
      }
    }

    const all = [...candidates.values()]
    const list = ctx.limit ? all.slice(0, ctx.limit) : all
    ctx.log(`\n${list.length} unique candidates resolved to ${ctx.marketSlug}; writing...`)

    if (ctx.dryRun) {
      result.skipped += list.length
      result.metadata = { groups: groupStats, candidates: list.length, dry_run: true, max_per_group: maxPerGroup }
      return result
    }

    let merged = 0
    let locationsCreated = 0

    for (const batch of chunk(list, 200)) {
      const names = batch.map((c) => c.normalized)
      const { data: existingRows, error: exErr } = await ctx.supabase
        .from("accounts")
        .select("*")
        .in("normalized_name", names)
        .eq("state", "CO")
      if (exErr) { result.errors.push(`batch lookup: ${exErr.message}`); continue }

      const existing = new Map<string, Record<string, unknown>>()
      for (const row of existingRows ?? []) existing.set(String(row.normalized_name), row)

      const toInsert: Array<Record<string, unknown>> = []

      for (const cand of batch) {
        const r = cand.record
        const registryFields = {
          registry_entity_id: r.entityid ?? null,
          registry_status: r.entitystatus ?? null,
          registry_formation_date: formationDate(r),
          registry_agent_name: agentName(r),
          registry_agent_address: agentAddress(r),
        }

        const prior = existing.get(cand.normalized)
        if (prior) {
          // Merge: backfill registry fields onto whatever is already there.
          // Verified rows keep their type, address, and name untouched.
          const patch: Record<string, unknown> = {}
          for (const [k, v] of Object.entries(registryFields)) {
            if (v !== null && (prior[k] === null || prior[k] === undefined || prior[k] === "")) patch[k] = v
          }
          if (prior.is_verified !== true) {
            if (!prior.account_type) patch.account_type = cand.accountType
            if (!prior.address && r.principaladdress1) patch.address = r.principaladdress1
            if (!prior.city && r.principalcity) patch.city = r.principalcity
            if (!prior.postal_code && r.principalzipcode) patch.postal_code = r.principalzipcode
            if (!prior.market_slug) patch.market_slug = cand.marketSlug
          }
          merged += 1
          if (Object.keys(patch).length) {
            const { error } = await ctx.supabase.from("accounts").update(patch).eq("id", prior.id)
            if (error) { result.errors.push(`merge ${cand.normalized}: ${error.message}`); continue }
            result.updated += 1
          } else {
            result.skipped += 1
          }
          continue
        }

        toInsert.push({
          name: r.entityname,
          normalized_name: cand.normalized,
          legal_name: r.entityname,
          account_type: cand.accountType,
          address: r.principaladdress1 ?? null,
          city: r.principalcity ?? null,
          state: "CO",
          postal_code: r.principalzipcode ?? null,
          market_slug: cand.marketSlug,
          region_slug: "colorado_front_range",
          ...registryFields,
          primary_source_slug: SOURCE_SLUG,
          // Set here too: this bulk path bypasses upsertAccount, so it has to
          // maintain attribution itself or these rows land with none.
          contributing_sources: [SOURCE_SLUG],
          source_record_id: r.entityid ?? null,
          confidence: 0.6,
          is_verified: false,
        })
      }

      if (toInsert.length) {
        const { data: inserted, error } = await ctx.supabase
          .from("accounts")
          .insert(toInsert)
          .select("id,normalized_name,address,city,postal_code,market_slug")
        if (error) {
          result.errors.push(`batch insert (${toInsert.length}): ${error.message}`)
          continue
        }
        result.created += inserted?.length ?? 0

        // One location per new account, straight from the principal address.
        // Safe to bulk-insert as primary: these accounts were just created, so
        // they cannot already have a location in this market.
        const locations = (inserted ?? [])
          .filter((a) => a.address)
          .map((a) => ({
            account_id: a.id,
            location_type: "office",
            address: a.address,
            city: a.city,
            state: "CO",
            postal_code: a.postal_code,
            market_slug: a.market_slug,
            region_slug: "colorado_front_range",
            is_primary: true,
            is_active: true,
            primary_source_slug: SOURCE_SLUG,
            confidence: 0.6,
            is_verified: false,
          }))
        if (locations.length) {
          const { error: locErr } = await ctx.supabase.from("account_locations").insert(locations)
          if (locErr) result.errors.push(`location batch: ${locErr.message}`)
          else locationsCreated += locations.length
        }
      }

      ctx.log(`  written ${result.created} new / ${result.updated} merged`)
    }

    result.metadata = {
      groups: groupStats,
      unique_candidates: all.length,
      merged_into_existing: merged,
      locations_created: locationsCreated,
      max_per_group: maxPerGroup,
      capped_groups: Object.entries(groupStats).filter(([, s]) => s.capped).map(([g]) => g),
    }
    return result
  },
}

/** Exposed for the merge-stats report. */
export async function countSosAccounts(supabase: SupabaseClient): Promise<number> {
  const { count } = await supabase
    .from("accounts")
    .select("id", { count: "exact", head: true })
    .eq("primary_source_slug", SOURCE_SLUG)
  return count ?? 0
}
