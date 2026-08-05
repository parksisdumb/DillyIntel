import type { AdapterResult, RunContext, SourceAdapter } from "../lib/adapter"
import { emptyResult, fetchJsonWithRetry, normalizeName, sleep } from "../lib/adapter"
import { linkSignalAccount, upsertAccount } from "../lib/upsert"

/**
 * ArcGIS FeatureServer commercial construction permits.
 *
 * Config-driven: a new city is an entry in PERMIT_CONFIGS plus a
 * supportedMarkets addition. Field names differ per jurisdiction, which is what
 * fieldMap absorbs — nothing below this line knows Denver's column names.
 *
 * Two outputs:
 *   A) contractor accounts, aggregated over a 3-year window
 *   B) permit signals, for the last 12 months
 */

const SOURCE_SLUG = "arcgis_permits"
const CONTRACTOR_MIN_PERMITS = 3
const CONTRACTOR_LOOKBACK_YEARS = 3
const SIGNAL_LOOKBACK_MONTHS = 12

interface PermitConfig {
  marketSlug: string
  endpoint: string
  maxRecordCount: number
  fieldMap: {
    contractor: string
    address: string
    valuation: string
    issued: string
    permitNum: string
    class: string
    parcelId: string
    units: string
  }
  city: string
  county: string
  state: string
}

const PERMIT_CONFIGS: Record<string, PermitConfig> = {
  denver: {
    marketSlug: "denver",
    endpoint:
      "https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/ODC_DEV_COMMERCIALCONSTPERMIT_P/FeatureServer/317/query",
    maxRecordCount: 2000,
    fieldMap: {
      contractor: "CONTRACTOR_NAME",
      address: "ADDRESS",
      valuation: "VALUATION",
      issued: "DATE_ISSUED",
      permitNum: "PERMIT_NUM",
      class: "CLASS",
      parcelId: "SCHEDNUM",
      units: "UNITS",
    },
    city: "Denver",
    county: "Denver",
    state: "CO",
  },
}

export type PermitWorkType =
  | "roofing"
  | "envelope"
  | "new_construction"
  | "tenant_improvement"
  | "repair_replace"
  | "addition"
  | "mechanical"
  | "other"

/**
 * Classify a permit's work type.
 *
 * IMPORTANT: 'roofing' and 'envelope' are unreachable from Denver's data and
 * are kept only so a source that DOES carry work descriptions can slot in
 * without a schema change. Denver publishes no description field at all — its
 * CLASS vocabulary is 15 coarse values (verified 2026-08-04), none naming a
 * trade — so the `description` argument is always empty here today.
 *
 * Mapping Repair/Replace to 'roofing' was considered and rejected: it covers
 * roof, facade, structural, and mechanical repair indiscriminately, and a
 * confident wrong label on the model's #2 ranking factor is worse than an
 * honest coarse one.
 */
export function classifyPermitWorkType(
  classValue: string | null,
  description?: string | null,
): PermitWorkType {
  const text = `${classValue ?? ""} ${description ?? ""}`.toUpperCase()

  // Only reachable when a source supplies real work text.
  if (/\b(REROOF|RE-ROOF|ROOF|ROOFING|MEMBRANE|SHINGLE|TPO|EPDM)\b/.test(text)) return "roofing"
  if (/\b(SIDING|WATERPROOF|FACADE|EXTERIOR|CLADDING|STUCCO)\b/.test(text)) return "envelope"
  if (/\b(HVAC|MECHANICAL|PLUMBING|ELECTRICAL|BOILER|FURNACE)\b/.test(text)) return "mechanical"

  // Denver's actual CLASS vocabulary.
  if (text.includes("NEW BUILDING") || text.includes("PHASED CONSTRUCTION") || text.includes("FOUNDATION ONLY")) {
    return "new_construction"
  }
  if (text.includes("ALTERATION") || text.includes("TENANT FINISH")) return "tenant_improvement"
  if (text.includes("REPAIR") || text.includes("REPLACE")) return "repair_replace"
  if (text.includes("ADDITION")) return "addition"
  return "other"
}

type Feature = {
  attributes: Record<string, unknown>
  geometry?: { x?: number; y?: number }
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s === "" ? null : s
}

async function probeCount(cfg: PermitConfig): Promise<number> {
  const url = `${cfg.endpoint}?where=1%3D1&returnCountOnly=true&f=json`
  const body = await fetchJsonWithRetry<{ count?: number }>(url, { label: "permit count" })
  return body.count ?? 0
}

/**
 * Page through the layer.
 *
 * ArcGIS intermittently returns an empty features array for a page that really
 * has rows, with HTTP 200 and no error body. A bare `if (!features.length)
 * break` therefore truncates silently. On an empty page we re-probe the total
 * and retry once before believing it.
 */
async function fetchAllFeatures(cfg: PermitConfig, ctx: RunContext, total: number): Promise<Feature[]> {
  const f = cfg.fieldMap
  const outFields = [f.contractor, f.address, f.valuation, f.issued, f.permitNum, f.class, f.parcelId, f.units].join(",")
  const features: Feature[] = []

  for (let offset = 0; offset < total; offset += cfg.maxRecordCount) {
    const url =
      `${cfg.endpoint}?where=1%3D1&outFields=${encodeURIComponent(outFields)}` +
      `&returnGeometry=true&outSR=4326&f=json` +
      `&resultOffset=${offset}&resultRecordCount=${cfg.maxRecordCount}` +
      `&orderByFields=${encodeURIComponent(f.permitNum)}`

    let page = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: `permits@${offset}` })

    if (!page.features?.length) {
      const recheck = await probeCount(cfg)
      if (offset < recheck) {
        ctx.log(`  empty page at offset ${offset} but ${recheck} exist — retrying`)
        await sleep(1500)
        page = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: `permits@${offset} retry` })
      }
    }
    if (!page.features?.length) break

    features.push(...page.features)
    if (features.length % 5000 < cfg.maxRecordCount) ctx.log(`  ...${features.length}/${total} permits fetched`)
    await sleep(150)
  }
  return features
}

export const arcgisPermitsAdapter: SourceAdapter = {
  slug: SOURCE_SLUG,
  name: "ArcGIS commercial construction permits",
  sourceType: "permit_data",
  supportedMarkets: Object.keys(PERMIT_CONFIGS),

  async run(ctx: RunContext): Promise<AdapterResult> {
    const result = { ...emptyResult(), metadata: {} as Record<string, unknown> }
    const cfg = PERMIT_CONFIGS[ctx.marketSlug]
    if (!cfg) throw new Error(`No permit config for market "${ctx.marketSlug}"`)
    const f = cfg.fieldMap

    const total = await probeCount(cfg)
    ctx.log(`${total} permits in layer`)

    const features = await fetchAllFeatures(cfg, ctx, total)
    result.seen = features.length
    ctx.log(`fetched ${features.length} permits`)

    const now = Date.now()
    const contractorCutoff = now - CONTRACTOR_LOOKBACK_YEARS * 365.25 * 24 * 3600 * 1000
    const signalCutoff = now - SIGNAL_LOOKBACK_MONTHS * 30.44 * 24 * 3600 * 1000

    // ---- A) contractor aggregation --------------------------------------
    type Agg = {
      name: string
      count: number
      count12: number
      repair: number
      repair12: number
      valuation: number
      last: number
    }
    const byContractor = new Map<string, Agg>()
    const workTypeTotals: Record<string, number> = {}
    const twelveMoCutoff = now - 365 * 24 * 3600 * 1000

    for (const feat of features) {
      const a = feat.attributes
      const issued = num(a[f.issued])
      const contractor = str(a[f.contractor])
      const workType = classifyPermitWorkType(str(a[f.class]))
      workTypeTotals[workType] = (workTypeTotals[workType] ?? 0) + 1

      if (!issued || !contractor) continue
      if (issued < contractorCutoff) continue

      const key = normalizeName(contractor)
      if (!key) continue
      const prev =
        byContractor.get(key) ??
        { name: contractor, count: 0, count12: 0, repair: 0, repair12: 0, valuation: 0, last: 0 }
      prev.count += 1
      prev.valuation += num(a[f.valuation]) ?? 0
      prev.last = Math.max(prev.last, issued)
      const recent = issued >= twelveMoCutoff
      if (recent) prev.count12 += 1
      if (workType === "repair_replace") {
        prev.repair += 1
        if (recent) prev.repair12 += 1
      }
      byContractor.set(key, prev)
    }

    ctx.log(`work-type distribution: ${JSON.stringify(workTypeTotals)}`)

    const qualifying = [...byContractor.entries()].filter(([, v]) => v.count >= CONTRACTOR_MIN_PERMITS)
    ctx.log(
      `${byContractor.size} contractors in ${CONTRACTOR_LOOKBACK_YEARS}y window, ` +
        `${qualifying.length} with ${CONTRACTOR_MIN_PERMITS}+ permits`,
    )

    const contractorAccountId = new Map<string, string>()

    if (!ctx.dryRun) {
      for (const [key, agg] of qualifying) {
        try {
          const account = await upsertAccount(ctx.supabase, {
            name: agg.name,
            account_type: "general_contractor",
            city: cfg.city,
            state: cfg.state,
            county: cfg.county,
            market_slug: cfg.marketSlug,
            region_slug: "colorado_front_range",
            primary_source_slug: SOURCE_SLUG,
            source_record_id: key,
            confidence: 0.8,
          })
          contractorAccountId.set(key, account.id)
          if (account.created) result.created += 1
          else result.updated += 1

          // Derived permit stats, overwritten wholesale each run.
          //
          // permit_frequency_score is deliberately count-driven: a contractor
          // pulling 40 small permits a year is a recurring buyer, while one
          // $300M ground-up tower is a single event. Valuation is retained for
          // reference but no longer sets rank. priority_score is now owned by
          // recompute_account_scores(), not written here.
          const freq = Math.min(100, agg.count12 * 6 + agg.repair12 * 4 + agg.count)

          const { error } = await ctx.supabase
            .from("accounts")
            .update({
              permit_count: agg.count,
              total_permit_count: agg.count,
              permit_count_12mo: agg.count12,
              repair_permit_count: agg.repair,
              repair_permit_count_12mo: agg.repair12,
              permit_valuation_total: agg.valuation,
              permit_frequency_score: freq,
              last_permit_date: new Date(agg.last).toISOString().slice(0, 10),
            })
            .eq("id", account.id)
          if (error) result.errors.push(`permit stats ${key}: ${error.message}`)
        } catch (e) {
          result.errors.push(`contractor ${key}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      ctx.log(`contractor accounts: ${result.created} created, ${result.updated} updated`)
    }

    // ---- B) permit signals ----------------------------------------------
    const recent = features.filter((feat) => {
      const issued = num(feat.attributes[f.issued])
      return issued !== null && issued >= signalCutoff
    })
    ctx.log(`${recent.length} permits in the last ${SIGNAL_LOOKBACK_MONTHS} months -> signals`)

    let signalsCreated = 0
    let signalsLinked = 0

    if (!ctx.dryRun) {
      const rows = recent
        .map((feat) => {
          const a = feat.attributes
          const permitNum = str(a[f.permitNum])
          const issued = num(a[f.issued])
          if (!permitNum || !issued) return null
          const address = str(a[f.address]) ?? "(no address)"
          const cls = str(a[f.class]) ?? "Permit"
          return {
            signal_type: "building_permit",
            title: `${cls} — ${address}`,
            occurred_at: new Date(issued).toISOString(),
            market_slug: cfg.marketSlug,
            state: cfg.state,
            county: cfg.county,
            city: cfg.city,
            latitude: feat.geometry?.y ?? null,
            longitude: feat.geometry?.x ?? null,
            estimated_value: num(a[f.valuation]),
            metadata: {
              permit_num: permitNum,
              class: cls,
              work_type: classifyPermitWorkType(cls),
              contractor_name: str(a[f.contractor]),
              parcel_id: str(a[f.parcelId]),
              units: num(a[f.units]),
            },
            source_slug: SOURCE_SLUG,
            source_record_id: permitNum,
          }
        })
        .filter((r): r is NonNullable<typeof r> => r !== null)

      // Dedup within the batch: upsert rejects a payload that hits the same
      // conflict target twice.
      const uniq = new Map<string, (typeof rows)[number]>()
      for (const r of rows) uniq.set(r.source_record_id, r)
      const deduped = [...uniq.values()]

      for (let i = 0; i < deduped.length; i += 500) {
        const batch = deduped.slice(i, i + 500)
        const { data, error } = await ctx.supabase
          .from("signals")
          .upsert(batch, { onConflict: "source_slug,source_record_id" })
          .select("id,source_record_id,metadata")
        if (error) {
          result.errors.push(`signal batch @${i}: ${error.message}`)
          continue
        }
        signalsCreated += data?.length ?? 0

        for (const sig of data ?? []) {
          const meta = sig.metadata as { contractor_name?: string } | null
          const cname = meta?.contractor_name
          if (!cname) continue
          const accountId = contractorAccountId.get(normalizeName(cname))
          if (!accountId) continue
          try {
            await linkSignalAccount(ctx.supabase, sig.id as string, accountId, "contractor_on_permit", 0.8)
            signalsLinked += 1
          } catch (e) {
            result.errors.push(`link signal: ${e instanceof Error ? e.message : String(e)}`)
          }
        }
        ctx.log(`  signals upserted ${Math.min(i + 500, deduped.length)}/${deduped.length}`)
      }
    }

    result.metadata = {
      permits_in_layer: total,
      permits_fetched: features.length,
      contractors_in_window: byContractor.size,
      contractors_qualifying: qualifying.length,
      contractor_min_permits: CONTRACTOR_MIN_PERMITS,
      contractor_lookback_years: CONTRACTOR_LOOKBACK_YEARS,
      signal_lookback_months: SIGNAL_LOOKBACK_MONTHS,
      signals_upserted: signalsCreated,
      signals_linked_to_contractor: signalsLinked,
    }
    return result
  },
}
