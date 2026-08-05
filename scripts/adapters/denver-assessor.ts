import type { AdapterResult, RunContext, SourceAdapter } from "../lib/adapter"
import { emptyResult, fetchJsonWithRetry, sleep } from "../lib/adapter"
import { normalizeAddress, normalizeName } from "../lib/normalize"
import { buildMatchIndex, findAccountMatch, isAmbiguous } from "../lib/match"

/**
 * Denver assessor parcels -> properties, and owner-of-record -> account links.
 *
 * This is the portfolio-size signal: the #1 ranking factor, and null everywhere
 * before this adapter. An account linked to 40 parcels is one relationship
 * covering 40 roofs.
 *
 * Field names below were read from the live layer on 2026-08-04, not guessed:
 * OWNER_NAME, SITUS_ADDRESS_LINE1, D_CLASS_CN, COM_GROSS_AREA, TOT_UNITS,
 * SCHEDNUM, APPRAISED_TOTAL_VALUE, COM_ORIG_YEAR_BUILT.
 *
 * SCHEDNUM is the same parcel key the permit layer carries, so permits and
 * parcels join directly.
 */

const SOURCE_SLUG = "denver_assessor"
const ENDPOINT =
  "https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/ODC_PROP_PARCELS_A/FeatureServer/245/query"
const PAGE = 2000

/**
 * Commercial filter on the human-readable class.
 *
 * Single-family, condominium, rowhouse, duplex, and vacant land are excluded:
 * they are not commercial roofs and would drown the signal. Apartments ARE
 * included — multifamily is a core segment.
 */
const COMMERCIAL_WHERE =
  "D_CLASS_CN LIKE 'COMMERCIAL%' OR D_CLASS_CN LIKE 'INDUSTRIAL%' " +
  "OR D_CLASS_CN LIKE '%APARTMENT%' OR D_CLASS_CN LIKE 'RETAIL%' " +
  "OR D_CLASS_CN LIKE '%MULTI UNIT%'"

const OUT_FIELDS = [
  "SCHEDNUM", "OWNER_NAME", "OWNER_ADDRESS_LINE1", "OWNER_CITY", "OWNER_STATE", "OWNER_ZIP",
  "SITUS_ADDRESS_LINE1", "SITUS_CITY", "SITUS_ZIP", "D_CLASS_CN", "COM_STRUCTURE_TYPE",
  "COM_GROSS_AREA", "COM_NET_AREA", "COM_ORIG_YEAR_BUILT", "TOT_UNITS", "LAND_AREA",
  "APPRAISED_TOTAL_VALUE",
].join(",")

/** D_CLASS_CN -> our property_type vocabulary. */
function mapPropertyType(dClass: string | null): string {
  const c = (dClass ?? "").toUpperCase()
  if (c.includes("APARTMENT") || c.includes("MULTI UNIT")) return "multifamily"
  if (c.includes("WAREHOUSE") || c.includes("INDUSTRIAL")) {
    if (c.includes("CHURCH")) return "religious"
    if (c.includes("SCHOOL")) return "education"
    return "industrial"
  }
  if (c.includes("MEDICAL")) return "healthcare"
  if (c.includes("RESTAURANT") || c.includes("RETAIL") || c.includes("SHOPPING")) return "retail"
  if (c.includes("OFFICE")) return "office"
  if (c.includes("MIXED")) return "mixed_use"
  if (c.includes("COMMERCIAL")) return "office"
  return "other"
}

/**
 * Owner names that are not companies we can sell to.
 *
 * Government and utility owners are real roofs but not prospects, and matching
 * them would attach hundreds of parcels to whatever account happens to share a
 * token with "CITY AND COUNTY OF DENVER".
 */
const OWNER_BLOCKLIST = [
  // Both spellings: the assessor uses "&" on most rows and "AND" on some, and
  // the first pass let 275 "CITY & COUNTY OF DENVER" parcels through.
  "CITY AND COUNTY OF DENVER", "CITY & COUNTY OF DENVER",
  "STATE OF COLORADO", "UNITED STATES", "REGIONAL TRANSPORTATION DISTRICT",
  "URBAN DRAINAGE", "HOUSING AUTHORITY", "PUBLIC SERVICE CO",
  "BOARD OF DIRECTORS OF THE AURARIA",
]
function isBlockedOwner(name: string): boolean {
  const n = name.toUpperCase()
  return OWNER_BLOCKLIST.some((b) => n.includes(b))
}

type Feature = { attributes: Record<string, unknown> }

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s === "" || s === "null" ? null : s
}
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = Number(v)
  return Number.isFinite(n) && n !== 0 ? n : null
}

export const denverAssessorAdapter: SourceAdapter = {
  slug: SOURCE_SLUG,
  name: "Denver assessor — commercial parcels and owners",
  sourceType: "assessor",
  supportedMarkets: ["denver"],

  async run(ctx: RunContext): Promise<AdapterResult> {
    const result = { ...emptyResult(), metadata: {} as Record<string, unknown> }

    const countUrl = `${ENDPOINT}?where=${encodeURIComponent(COMMERCIAL_WHERE)}&returnCountOnly=true&f=json`
    const total = (await fetchJsonWithRetry<{ count?: number }>(countUrl, { label: "parcel count" })).count ?? 0
    ctx.log(`${total} commercial parcels`)

    const budget = ctx.limit ? Math.min(total, ctx.limit) : total
    const features: Feature[] = []

    for (let offset = 0; offset < budget; offset += PAGE) {
      const url =
        `${ENDPOINT}?where=${encodeURIComponent(COMMERCIAL_WHERE)}` +
        `&outFields=${encodeURIComponent(OUT_FIELDS)}&returnGeometry=false&f=json` +
        `&resultOffset=${offset}&resultRecordCount=${Math.min(PAGE, budget - offset)}` +
        `&orderByFields=SCHEDNUM`
      const page = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: `parcels@${offset}` })
      if (!page.features?.length) break
      features.push(...page.features)
      if (features.length % 4000 < PAGE) ctx.log(`  ...${features.length}/${budget} parcels`)
      await sleep(150)
    }

    result.seen = features.length
    ctx.log(`fetched ${features.length} parcels`)

    if (ctx.dryRun) {
      result.skipped = features.length
      result.metadata = { parcels: features.length, dry_run: true }
      return result
    }

    // ---- properties ---------------------------------------------------------
    const rows = features
      .map((f) => {
        const a = f.attributes
        const address = str(a.SITUS_ADDRESS_LINE1)
        const sched = str(a.SCHEDNUM)
        if (!address || !sched) return null
        return {
          address,
          normalized_address: normalizeAddress(address),
          city: str(a.SITUS_CITY) ?? "Denver",
          state: "CO",
          postal_code: str(a.SITUS_ZIP),
          county: "Denver",
          market_slug: "denver",
          property_type: mapPropertyType(str(a.D_CLASS_CN)),
          property_subtype: str(a.COM_STRUCTURE_TYPE),
          building_sqft: num(a.COM_GROSS_AREA),
          building_sqft_source: num(a.COM_GROSS_AREA) ? "assessor" : null,
          lot_sqft: num(a.LAND_AREA),
          units: num(a.TOT_UNITS),
          year_built: num(a.COM_ORIG_YEAR_BUILT),
          assessed_value: num(a.APPRAISED_TOTAL_VALUE),
          parcel_id: sched,
          owner_name_raw: str(a.OWNER_NAME),
          owner_mailing_address: [str(a.OWNER_ADDRESS_LINE1), str(a.OWNER_CITY), str(a.OWNER_STATE), str(a.OWNER_ZIP)]
            .filter(Boolean).join(", ") || null,
          primary_source_slug: SOURCE_SLUG,
          source_record_id: sched,
          confidence: 0.9,
          is_verified: false,
        }
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)

    // Dedup within the payload: upsert rejects a batch that hits the same
    // conflict target twice, and a few parcels share a schedule number.
    const uniq = new Map<string, (typeof rows)[number]>()
    for (const r of rows) uniq.set(r.source_record_id, r)
    const deduped = [...uniq.values()]

    const propertyIdByParcel = new Map<string, string>()
    for (let i = 0; i < deduped.length; i += 500) {
      const batch = deduped.slice(i, i + 500)
      const { data, error } = await ctx.supabase
        .from("properties")
        .upsert(batch, { onConflict: "primary_source_slug,source_record_id" })
        .select("id,parcel_id")
      if (error) { result.errors.push(`property batch @${i}: ${error.message}`); continue }
      for (const p of data ?? []) propertyIdByParcel.set(String(p.parcel_id), p.id as string)
      result.created += data?.length ?? 0
      if (i % 4000 === 0) ctx.log(`  ...${i + batch.length}/${deduped.length} properties written`)
    }
    ctx.log(`${propertyIdByParcel.size} properties upserted`)

    // ---- owner -> account matching -----------------------------------------
    ctx.log("building match index...")
    await buildMatchIndex(ctx.supabase)

    // One resolution per distinct owner name, not per parcel: a large owner
    // holds dozens of parcels under the identical string.
    const ownerCache = new Map<string, string | null>()
    let matched = 0
    let ambiguous = 0
    let blocked = 0
    const links: Array<{ account_id: string; property_id: string; relationship: string; source_slug: string; confidence: number }> = []
    const matchLevels: Record<string, number> = {}

    for (const r of deduped) {
      const owner = r.owner_name_raw
      const propertyId = propertyIdByParcel.get(r.source_record_id)
      if (!owner || !propertyId) { result.skipped += 1; continue }
      if (isBlockedOwner(owner)) { blocked += 1; result.skipped += 1; continue }

      const key = normalizeName(owner)
      let accountId: string | null
      if (ownerCache.has(key)) {
        accountId = ownerCache.get(key) ?? null
      } else {
        const m = await findAccountMatch(ctx.supabase, owner, r.city, "CO")
        if (isAmbiguous(m)) {
          ambiguous += 1
          accountId = null
        } else {
          accountId = m?.accountId ?? null
          if (m) matchLevels[m.matchLevel] = (matchLevels[m.matchLevel] ?? 0) + 1
        }
        ownerCache.set(key, accountId)
      }

      if (!accountId) { result.skipped += 1; continue }
      matched += 1
      links.push({
        account_id: accountId,
        property_id: propertyId,
        relationship: "owns",
        source_slug: SOURCE_SLUG,
        confidence: 0.85,
      })
    }

    ctx.log(`${ownerCache.size} distinct owners; ${matched} parcels matched to accounts`)

    for (let i = 0; i < links.length; i += 500) {
      const batch = links.slice(i, i + 500)
      const { error } = await ctx.supabase
        .from("account_properties")
        .upsert(batch, { onConflict: "account_id,property_id,relationship" })
      if (error) result.errors.push(`link batch @${i}: ${error.message}`)
      else result.updated += batch.length
    }

    result.metadata = {
      parcels_available: total,
      parcels_fetched: features.length,
      properties_written: propertyIdByParcel.size,
      distinct_owners: ownerCache.size,
      owners_matched: [...ownerCache.values()].filter(Boolean).length,
      parcels_linked: matched,
      ambiguous_owners: ambiguous,
      blocked_government_owners: blocked,
      match_levels: matchLevels,
    }
    return result
  },
}
