import type { AdapterResult, RunContext, SourceAdapter } from "../lib/adapter"
import { emptyResult, fetchJsonWithRetry, sleep } from "../lib/adapter"
import { normalizeAddress } from "../lib/normalize"
import { resolveMarketOrThrow } from "../lib/market"

/**
 * County assessor parcels — ONE adapter, many county configs.
 *
 * Portfolio size is the heaviest term in priority_score, and before this it was
 * computed from Denver alone. Adding a county is a config entry below; there is
 * deliberately no per-county script.
 *
 * Every field name here was read from the live service on 2026-08-06. See
 * docs/DATA_SOURCES.md for the probe results and, more importantly, for why
 * class-name rules are never portable between counties.
 */

const SOURCE_PREFIX = "assessor_"
const STATEWIDE_ENDPOINT =
  "https://gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0/query"

export interface CountyConfig {
  countyName: string
  countyFips: string
  marketSlug: string
  sourceType: "arcgis" | "statewide"
  endpoint: string
  /** Extra server-side predicate, e.g. countyName filter on the statewide layer. */
  baseWhere?: string
  fieldMap: {
    parcelId: string
    ownerName: string
    ownerMailingAddress?: string
    ownerMailingCity?: string
    ownerMailingState?: string
    ownerMailingZip?: string
    situsAddress?: string
    /** Situs built from parts, when the service has no single address field. */
    situsParts?: string[]
    situsCity?: string
    situsZip?: string
    propertyClass: string
    buildingSqft?: string
    yearBuilt?: string
    assessedValue?: string
    units?: string
  }
  /** Decides commercial inclusion AND the subtype tag. null = exclude. */
  classify: (classValue: string) => { include: boolean; subtype: string | null; type: string }
  /**
   * Locality assertion. After page one we group by this field and require the
   * dominant value to match. A Douglas County NEBRASKA layer was very nearly
   * ingested as Colorado; this is the guard that would have caught it.
   */
  locality: { field: string; expected: string[] }
  maxRecordCount?: number
}

// ---------------------------------------------------------------------------
// classification helpers
// ---------------------------------------------------------------------------

const SMALL_MF = "small_multifamily"
const INST = "institutional_exempt"

/** Denver — 104-value vocabulary, audited value by value. */
function classifyDenver(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").toUpperCase()
  // Possessory Interest names the LESSEE, not the building owner. Excluding
  // these prevents attributing roofs to tenants.
  if (c.includes("P.I.") || c.includes("POSSESSORY")) return { include: false, subtype: null, type: "" }
  // Denver's SPECIAL PURPOSE is HOA common area — the opposite of Arapahoe's.
  if (c === "SPECIAL PURPOSE") return { include: false, subtype: null, type: "" }

  if (c.includes("STADIUM")) return { include: true, subtype: "stadium", type: "other" }
  if (c === "STOCK SHOW") return { include: true, subtype: "stadium", type: "other" }
  if (c.includes("4 TO 8 UNITS") || c.includes("BOARDING HOME"))
    return { include: true, subtype: SMALL_MF, type: "multifamily" }
  if (c.includes("APARTMENT") || c.includes("MULTI UNIT") || c.includes("SENIOR CITIZEN"))
    return { include: true, subtype: null, type: "multifamily" }
  if (c.includes("NURSING FACILITY")) return { include: true, subtype: INST, type: "healthcare" }
  if (c.includes("CHURCH")) return { include: true, subtype: INST, type: "religious" }
  if (c.includes("SCHOOL") || c.includes("PRESCHOOL")) return { include: true, subtype: INST, type: "education" }
  if (c.includes("MEDICAL")) return { include: true, subtype: null, type: "healthcare" }
  if (c.includes("HOTEL") || c.includes("MOTEL")) return { include: true, subtype: null, type: "hospitality" }
  if (c.includes("WAREHOUSE") || c.startsWith("INDUSTRIAL")) return { include: true, subtype: null, type: "industrial" }
  if (c.includes("RETAIL") || c.includes("SHOPPING") || c.includes("RESTAURANT"))
    return { include: true, subtype: null, type: "retail" }
  if (c.includes("OFFICE")) return { include: true, subtype: null, type: "office" }
  if (c === "GOLF COURSE" || c.includes("W/MIXED USE")) return { include: true, subtype: null, type: "mixed_use" }
  if (c.startsWith("COMMERCIAL")) return { include: true, subtype: null, type: "office" }
  return { include: false, subtype: null, type: "" }
}

/**
 * Jefferson — Colorado state ARL codes. 2xxx commercial, 3xxx industrial.
 * The only standardized vocabulary in the Front Range.
 */
function classifyJefferson(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").trim()
  if (/^2/.test(c)) return { include: true, subtype: null, type: "office" }
  if (/^3/.test(c)) return { include: true, subtype: null, type: "industrial" }
  return { include: false, subtype: null, type: "" }
}

/** Arapahoe — PUC. SPECIAL PURPOSE here is hospitals and stadiums: include. */
function classifyArapahoe(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").toUpperCase()
  if (c.includes("POSSESSORY") || c.includes("AIRPORT-POSSESSORY")) return { include: false, subtype: null, type: "" }
  if (c === "SPECIAL PURPOSE") return { include: true, subtype: null, type: "other" }
  if (c === "MULTI-UNITS (4-8)") return { include: true, subtype: SMALL_MF, type: "multifamily" }
  if (c.startsWith("MULTI-UNITS")) return { include: true, subtype: null, type: "multifamily" }
  if (c.includes("RELIGIOUS PURPOSES NON") || c.includes("PRIVATE SCHOOLS NON") || c.includes("CHARITABLE NON"))
    return { include: true, subtype: INST, type: "religious" }
  if (c === "COMMERCIAL CONDO" || c === "MERCHANDISING") return { include: true, subtype: null, type: "retail" }
  if (c === "WAREHOUSE/STORAGE" || c === "MANUFACTURING/PROCESSING") return { include: true, subtype: null, type: "industrial" }
  if (c === "OFFICES") return { include: true, subtype: null, type: "office" }
  if (c === "LODGING") return { include: true, subtype: null, type: "hospitality" }
  if (c === "RECREATION") return { include: true, subtype: null, type: "other" }
  if (c === "PARTIALLY EXEMPT COMMERCIAL" || c === "MULTI-USE (COMMERCIAL)")
    return { include: true, subtype: null, type: "mixed_use" }
  return { include: false, subtype: null, type: "" }
}

/** Douglas CO — ACCOUNT_TYPE_CODE. Exempt is mostly government; the owner blocklist filters it. */
function classifyDouglas(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").toUpperCase()
  if (c === "POSSESSORY INT") return { include: false, subtype: null, type: "" }
  if (c === "COMMERCIAL") return { include: true, subtype: null, type: "office" }
  if (c === "INDUSTRIAL") return { include: true, subtype: null, type: "industrial" }
  if (c === "EXEMPT") return { include: true, subtype: INST, type: "other" }
  return { include: false, subtype: null, type: "" }
}

/** Boulder — AcctType. */
function classifyBoulder(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").toUpperCase()
  if (c.includes("POSS INTEREST")) return { include: false, subtype: null, type: "" }
  if (c === "HANGAR") return { include: true, subtype: "aviation", type: "industrial" }
  if (c === "AFFORDABLE RES") return { include: true, subtype: SMALL_MF, type: "multifamily" }
  if (c === "APARTMENT") return { include: true, subtype: null, type: "multifamily" }
  if (c === "COMMERCIAL") return { include: true, subtype: null, type: "office" }
  if (c === "INDUSTRIAL") return { include: true, subtype: null, type: "industrial" }
  if (c === "MIXED USE") return { include: true, subtype: null, type: "mixed_use" }
  if (c === "EXEMPT" || c === "PART EXEMPT") return { include: true, subtype: INST, type: "other" }
  if (c === "BED & BREAK") return { include: true, subtype: null, type: "hospitality" }
  return { include: false, subtype: null, type: "" }
}

/** Broomfield — ACCOUNTTYPE abbreviations. */
function classifyBroomfield(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").toUpperCase()
  if (c === "COMM" || c === "COMM CONDO") return { include: true, subtype: null, type: "office" }
  if (c === "MIXED USE") return { include: true, subtype: null, type: "mixed_use" }
  if (c === "MULTRES") return { include: true, subtype: null, type: "multifamily" }
  if (c === "EXMPT" || c === "PARTEXMPT") return { include: true, subtype: INST, type: "other" }
  return { include: false, subtype: null, type: "" }
}

/** Statewide layer (Adams, Larimer) — coarse landUseDsc. */
function classifyStatewide(v: string): { include: boolean; subtype: string | null; type: string } {
  const c = (v ?? "").toUpperCase()
  if (c === "COMMERCIAL") return { include: true, subtype: null, type: "office" }
  if (c === "INDUSTRIAL") return { include: true, subtype: null, type: "industrial" }
  if (c === "MULTIPLE UNIT") return { include: true, subtype: null, type: "multifamily" }
  if (c === "EXEMPT" || c === "PARTIAL EXEMPT") return { include: true, subtype: INST, type: "other" }
  return { include: false, subtype: null, type: "" }
}

// ---------------------------------------------------------------------------
// county configs
// ---------------------------------------------------------------------------

export const COUNTY_CONFIGS: Record<string, CountyConfig> = {
  denver: {
    countyName: "Denver", countyFips: "08031", marketSlug: "denver", sourceType: "arcgis",
    endpoint: "https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/arcgis/rest/services/ODC_PROP_PARCELS_A/FeatureServer/245/query",
    fieldMap: {
      parcelId: "SCHEDNUM", ownerName: "OWNER_NAME",
      ownerMailingAddress: "OWNER_ADDRESS_LINE1", ownerMailingCity: "OWNER_CITY",
      ownerMailingState: "OWNER_STATE", ownerMailingZip: "OWNER_ZIP",
      situsAddress: "SITUS_ADDRESS_LINE1", situsCity: "SITUS_CITY", situsZip: "SITUS_ZIP",
      propertyClass: "D_CLASS_CN", buildingSqft: "COM_GROSS_AREA",
      yearBuilt: "COM_ORIG_YEAR_BUILT", assessedValue: "APPRAISED_TOTAL_VALUE", units: "TOT_UNITS",
    },
    classify: classifyDenver,
    locality: { field: "OWNER_STATE", expected: ["CO"] },
    maxRecordCount: 2000,
  },
  jefferson: {
    countyName: "Jefferson", countyFips: "08059", marketSlug: "denver", sourceType: "arcgis",
    endpoint: "https://services.arcgis.com/PFikmPaTMlt2KX1O/arcgis/rest/services/Jeffco_Parcels/FeatureServer/0/query",
    fieldMap: {
      parcelId: "PIN", ownerName: "OWNNAM",
      ownerMailingAddress: "MAILSTRNAM", ownerMailingCity: "MAILCTYNAM",
      ownerMailingState: "MAILSTENAM", ownerMailingZip: "MAILZIP5",
      situsAddress: "PRPADDRESS", situsCity: "PRPCTYNAM", situsZip: "PRPZIP5",
      propertyClass: "TAXCLS", buildingSqft: "LGLSQFT", yearBuilt: "STTYRBLT",
      assessedValue: "TOTACTVAL",
    },
    classify: classifyJefferson,
    locality: { field: "MAILSTENAM", expected: ["CO"] },
    maxRecordCount: 2000,
  },
  arapahoe: {
    countyName: "Arapahoe", countyFips: "08005", marketSlug: "denver", sourceType: "arcgis",
    endpoint: "https://gis.arapahoegov.com/arcgis/rest/services/OpenDataService/FeatureServer/0/query",
    fieldMap: {
      parcelId: "PARCEL_ID", ownerName: "Owner",
      ownerMailingAddress: "Owner_Mail_Address", ownerMailingCity: "Owner_City",
      ownerMailingState: "Owner_State", ownerMailingZip: "Owner_Zip",
      situsAddress: "Situs_Address", situsCity: "City", situsZip: "Zip",
      propertyClass: "PUC", assessedValue: "Appr_Value",
    },
    classify: classifyArapahoe,
    locality: { field: "Owner_State", expected: ["CO"] },
    maxRecordCount: 2000,
  },
  douglas: {
    countyName: "Douglas", countyFips: "08035", marketSlug: "denver", sourceType: "arcgis",
    // Douglas County COLORADO. An ArcGIS search for "Douglas County Colorado
    // parcels" returns a NEBRASKA layer first; see docs/DATA_SOURCES.md.
    endpoint: "https://services.arcgis.com/seTexOicoRXDvRsJ/arcgis/rest/services/Parcels_A_view/FeatureServer/0/query",
    fieldMap: {
      parcelId: "ACCOUNT_NO", ownerName: "OWNER_NAME",
      ownerMailingAddress: "MAILING_ADDRESS_LINE_1", ownerMailingCity: "MAILING_CITY_NAME",
      ownerMailingState: "MAILING_STATE", ownerMailingZip: "MAILING_ZIP_CODE",
      situsAddress: "LOCATION_ADDRESS", situsCity: "CITY_NAME", situsZip: "LOCATION_ZIP_CODE",
      propertyClass: "ACCOUNT_TYPE_CODE", assessedValue: "TOTAL_ACTUAL_VALUE",
    },
    classify: classifyDouglas,
    locality: { field: "MAILING_STATE", expected: ["CO"] },
    maxRecordCount: 2000,
  },
  boulder: {
    countyName: "Boulder", countyFips: "08013", marketSlug: "denver", sourceType: "arcgis",
    endpoint: "https://maps.bouldercounty.org/arcgis/rest/services/PARCELS/PARCELS_OWNER/FeatureServer/0/query",
    fieldMap: {
      parcelId: "AccountNo", ownerName: "OwnerName",
      ownerMailingAddress: "MailAddr1", ownerMailingCity: "MailCity",
      ownerMailingState: "MailState", ownerMailingZip: "MailZip",
      situsParts: ["StrNum", "StrPrx", "Street", "StrSuf"], situsCity: "StrCity",
      propertyClass: "AcctType",
    },
    classify: classifyBoulder,
    locality: { field: "MailState", expected: ["CO"] },
    maxRecordCount: 2000,
  },
  broomfield: {
    countyName: "Broomfield", countyFips: "08014", marketSlug: "denver", sourceType: "arcgis",
    endpoint: "https://services1.arcgis.com/vXSRPZbyyOmH9pek/arcgis/rest/services/Parcels/FeatureServer/0/query",
    fieldMap: {
      parcelId: "OBJECTID", ownerName: "OWNERNAME",
      ownerMailingAddress: "OWNERADDRESS_ADDRESS1", ownerMailingCity: "OWNERADDRESS_CITY",
      ownerMailingState: "OWNERADDRESS_STATE", ownerMailingZip: "OWNERADDRESS_ZIP",
      situsAddress: "SITUS_FULL_ADDRESS",
      propertyClass: "ACCOUNTTYPE", yearBuilt: "ACTUALYEARBUILT",
    },
    classify: classifyBroomfield,
    locality: { field: "OWNERADDRESS_STATE", expected: ["CO"] },
    maxRecordCount: 2000,
  },
  adams: {
    countyName: "Adams", countyFips: "08001", marketSlug: "denver", sourceType: "statewide",
    endpoint: STATEWIDE_ENDPOINT, baseWhere: "countyName='Adams'",
    fieldMap: {
      parcelId: "parcel_id", ownerName: "owner",
      ownerMailingAddress: "ownerAdd", ownerMailingCity: "ownAddCty",
      ownerMailingState: "ownAddStt", ownerMailingZip: "ownAddZip",
      situsAddress: "situsAdd", situsCity: "sitAddCty", situsZip: "sitAddZip",
      propertyClass: "landUseDsc", assessedValue: "apprValTot",
    },
    classify: classifyStatewide,
    locality: { field: "countyName", expected: ["Adams"] },
    maxRecordCount: 2000,
  },
  larimer: {
    countyName: "Larimer", countyFips: "08069", marketSlug: "fort_collins", sourceType: "statewide",
    endpoint: STATEWIDE_ENDPOINT, baseWhere: "countyName='Larimer'",
    fieldMap: {
      parcelId: "parcel_id", ownerName: "owner",
      ownerMailingAddress: "ownerAdd", ownerMailingCity: "ownAddCty",
      ownerMailingState: "ownAddStt", ownerMailingZip: "ownAddZip",
      situsAddress: "situsAdd", situsCity: "sitAddCty", situsZip: "sitAddZip",
      propertyClass: "landUseDsc", assessedValue: "apprValTot",
    },
    classify: classifyStatewide,
    locality: { field: "countyName", expected: ["Larimer"] },
    maxRecordCount: 2000,
  },
}

// ---------------------------------------------------------------------------
// adapter
// ---------------------------------------------------------------------------

type Feature = { attributes: Record<string, unknown> }

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s === "" || s.toLowerCase() === "null" ? null : s
}
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = Number(v)
  return Number.isFinite(n) && n !== 0 ? n : null
}

/**
 * Assert the layer really is the county we think it is.
 *
 * A Douglas County NEBRASKA layer was nearly ingested as Colorado: right parcel
 * count, better schema than the real thing, top hit on an ArcGIS search. Only
 * reading the data caught it. This runs on every county, every run.
 */
async function assertLocality(cfg: CountyConfig, ctx: RunContext): Promise<string> {
  const stats = encodeURIComponent(
    '[{"statisticType":"count","onStatisticField":"OBJECTID","outStatisticFieldName":"c"}]',
  )
  const where = encodeURIComponent(cfg.baseWhere ?? "1=1")
  const url =
    `${cfg.endpoint}?where=${where}&f=json&returnGeometry=false` +
    `&groupByFieldsForStatistics=${cfg.locality.field}&outStatistics=${stats}` +
    `&orderByFields=${encodeURIComponent("c DESC")}&resultRecordCount=3`
  const body = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: "locality" })
  const top = body.features?.[0]?.attributes
  const dominant = top ? String(top[cfg.locality.field] ?? "").trim() : ""
  const count = top ? Number(top.c ?? 0) : 0

  if (!cfg.locality.expected.some((e) => e.toUpperCase() === dominant.toUpperCase())) {
    throw new Error(
      `LOCALITY ASSERTION FAILED for ${cfg.countyName}: dominant ${cfg.locality.field} ` +
        `is "${dominant}" (${count} records), expected one of ` +
        `[${cfg.locality.expected.join(", ")}]. Refusing to ingest — this is very likely ` +
        `the wrong jurisdiction's layer.`,
    )
  }
  ctx.log(`locality OK: ${cfg.locality.field}="${dominant}" (${count})`)
  return dominant
}

function buildSitus(cfg: CountyConfig, a: Record<string, unknown>): string | null {
  const fm = cfg.fieldMap
  if (fm.situsAddress) return str(a[fm.situsAddress])
  if (fm.situsParts) {
    const parts = fm.situsParts.map((f) => str(a[f])).filter(Boolean)
    return parts.length ? parts.join(" ") : null
  }
  return null
}

export const countyAssessorAdapter: SourceAdapter = {
  slug: "county_assessor",
  name: "County assessor — commercial parcels and owners",
  sourceType: "assessor",
  supportedMarkets: ["denver", "colorado_springs", "fort_collins"],

  async run(ctx: RunContext): Promise<AdapterResult> {
    const countyKey = process.env.COUNTY ?? ""
    const cfg = COUNTY_CONFIGS[countyKey]
    if (!cfg) {
      throw new Error(
        `Set COUNTY to one of: ${Object.keys(COUNTY_CONFIGS).join(", ")} (got "${countyKey}")`,
      )
    }
    if (cfg.marketSlug !== ctx.marketSlug) {
      throw new Error(`County ${cfg.countyName} belongs to market ${cfg.marketSlug}, not ${ctx.marketSlug}`)
    }

    const result = { ...emptyResult(), metadata: {} as Record<string, unknown> }
    const fm = cfg.fieldMap
    const sourceSlug = `${SOURCE_PREFIX}${countyKey}`

    await assertLocality(cfg, ctx)

    // properties.primary_source_slug has an FK to sources, and each county
    // writes under its own slug so coverage is attributable per jurisdiction.
    const { error: srcErr } = await ctx.supabase.from("sources").upsert(
      {
        slug: sourceSlug,
        name: `${cfg.countyName} County Assessor — parcels`,
        source_type: "assessor",
        adapter_key: "county_assessor",
        state: "CO",
        market_slug: cfg.marketSlug,
        coverage_markets: [cfg.marketSlug],
        config: { county: cfg.countyName, fips: cfg.countyFips, source_type: cfg.sourceType },
        is_enabled: true,
      },
      { onConflict: "slug" },
    )
    if (srcErr) throw new Error(`register source ${sourceSlug}: ${srcErr.message}`)

    const outFields = [
      fm.parcelId, fm.ownerName, fm.ownerMailingAddress, fm.ownerMailingCity,
      fm.ownerMailingState, fm.ownerMailingZip, fm.situsAddress, ...(fm.situsParts ?? []),
      fm.situsCity, fm.situsZip, fm.propertyClass, fm.buildingSqft, fm.yearBuilt,
      fm.assessedValue, fm.units,
    ].filter(Boolean).join(",")

    const where = cfg.baseWhere ?? "1=1"
    const total = (await fetchJsonWithRetry<{ count?: number }>(
      `${cfg.endpoint}?where=${encodeURIComponent(where)}&returnCountOnly=true&f=json`,
      { label: "count" },
    )).count ?? 0
    ctx.log(`${cfg.countyName}: ${total} total parcels`)

    const page = cfg.maxRecordCount ?? 2000
    const budget = ctx.limit ? Math.min(total, ctx.limit) : total
    const rows: Array<Record<string, unknown>> = []
    const subtypeCounts: Record<string, number> = {}
    let commercial = 0

    let offset = 0
    while (offset < budget) {
      const url =
        `${cfg.endpoint}?where=${encodeURIComponent(where)}&outFields=${encodeURIComponent(outFields)}` +
        `&returnGeometry=false&f=json&resultOffset=${offset}` +
        `&resultRecordCount=${Math.min(page, budget - offset)}&orderByFields=${encodeURIComponent(fm.parcelId)}`
      let body = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: `${countyKey}@${offset}` })

      // ArcGIS can return an empty feature array with HTTP 200 and no error
      // body for a page that genuinely has rows. Never treat one empty page as
      // end-of-data while offset < total.
      if (!body.features?.length && offset < budget) {
        ctx.log(`  empty page at offset ${offset} of ${budget} — retrying`)
        await sleep(2000)
        body = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: `${countyKey}@${offset} retry` })
        if (!body.features?.length) {
          await sleep(4000)
          body = await fetchJsonWithRetry<{ features?: Feature[] }>(url, { label: `${countyKey}@${offset} retry2` })
        }
        if (!body.features?.length) {
          result.errors.push(`empty page at offset ${offset}/${budget} after 3 attempts — coverage incomplete`)
          break
        }
      }
      if (!body.features?.length) break

      for (const feat of body.features) {
        const a = feat.attributes
        result.seen += 1
        const verdict = cfg.classify(String(a[fm.propertyClass] ?? ""))
        if (!verdict.include) { result.skipped += 1; continue }
        commercial += 1

        const parcel = str(a[fm.parcelId])
        const address = buildSitus(cfg, a)
        if (!parcel || !address) { result.skipped += 1; continue }

        const city = fm.situsCity ? str(a[fm.situsCity]) : null
        // ALWAYS pass city — straddle-city overrides cannot fire without it.
        const market = await resolveMarketOrThrow({
          county: cfg.countyName,
          city,
          postalCode: fm.situsZip ? str(a[fm.situsZip]) : null,
          state: "CO",
          sourceSlug,
          recordId: parcel,
        })
        if (!market) { result.skipped += 1; continue }

        if (verdict.subtype) subtypeCounts[verdict.subtype] = (subtypeCounts[verdict.subtype] ?? 0) + 1

        rows.push({
          address,
          normalized_address: normalizeAddress(address),
          city, state: "CO",
          postal_code: fm.situsZip ? str(a[fm.situsZip]) : null,
          county: cfg.countyName,
          county_fips: cfg.countyFips,
          market_slug: market,
          property_type: verdict.type || "other",
          property_subtype: verdict.subtype,
          building_sqft: fm.buildingSqft ? num(a[fm.buildingSqft]) : null,
          building_sqft_source: fm.buildingSqft && num(a[fm.buildingSqft]) ? "assessor" : null,
          units: fm.units ? num(a[fm.units]) : null,
          year_built: fm.yearBuilt ? num(a[fm.yearBuilt]) : null,
          assessed_value: fm.assessedValue ? num(a[fm.assessedValue]) : null,
          parcel_id: parcel,
          owner_name_raw: str(a[fm.ownerName]),
          owner_mailing_address: [
            fm.ownerMailingAddress ? str(a[fm.ownerMailingAddress]) : null,
            fm.ownerMailingCity ? str(a[fm.ownerMailingCity]) : null,
            fm.ownerMailingState ? str(a[fm.ownerMailingState]) : null,
            fm.ownerMailingZip ? str(a[fm.ownerMailingZip]) : null,
          ].filter(Boolean).join(", ") || null,
          primary_source_slug: sourceSlug,
          source_record_id: parcel,
          confidence: 0.9,
          is_verified: false,
        })
      }
      // Advance by what the server ACTUALLY returned, never by what we asked
      // for. Arapahoe and Douglas cap maxRecordCount at 1000; requesting 2000
      // returned 1000, and advancing by 2000 skipped every other page — losing
      // exactly half of both counties while the run reported success. Trusting
      // the requested page size is only safe when it never exceeds the cap,
      // which is not knowable per-service without checking every time.
      offset += body.features.length

      if (rows.length % 4000 < page) ctx.log(`  ...${result.seen}/${budget} scanned, ${commercial} commercial`)
      await sleep(120)
    }

    if (result.seen < budget) {
      result.errors.push(
        `coverage incomplete: scanned ${result.seen} of ${budget} parcels`,
      )
    }

    ctx.log(`${commercial} commercial of ${result.seen} scanned; writing ${rows.length}`)
    if (ctx.dryRun) {
      result.skipped += rows.length
      result.metadata = { county: cfg.countyName, total, commercial, subtypes: subtypeCounts, dry_run: true }
      return result
    }

    const uniq = new Map<string, Record<string, unknown>>()
    for (const r of rows) uniq.set(String(r.source_record_id), r)
    const deduped = [...uniq.values()]

    for (let i = 0; i < deduped.length; i += 500) {
      const batch = deduped.slice(i, i + 500)
      const { data, error } = await ctx.supabase
        .from("properties")
        .upsert(batch, { onConflict: "primary_source_slug,source_record_id" })
        .select("id")
      if (error) { result.errors.push(`batch @${i}: ${error.message}`); continue }
      result.created += data?.length ?? 0
    }

    result.metadata = {
      county: cfg.countyName, county_fips: cfg.countyFips, source_slug: sourceSlug,
      total_parcels: total, commercial_parcels: commercial,
      written: deduped.length, subtypes: subtypeCounts,
      has_sqft: Boolean(fm.buildingSqft), has_year_built: Boolean(fm.yearBuilt),
    }
    return result
  },
}
