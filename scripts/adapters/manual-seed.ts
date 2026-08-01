import type { AdapterResult, RunContext, SourceAdapter } from "../lib/adapter"
import { emptyResult } from "../lib/adapter"
import { upsertAccount, upsertAccountLocation } from "../lib/upsert"

/**
 * High-confidence anchor accounts for the Colorado Front Range.
 *
 * Hand-curated, so everything here is is_verified = true / confidence 0.95 and
 * outranks anything the registry or permit adapters later infer.
 *
 * A national firm is ONE entry with several locations. The adapter runs per
 * market and only touches accounts that have a location in that market, so
 * running all three markets assembles the full multi-location picture.
 *
 * `address: null` means the source brief gave no street address (e.g. "Denver
 * metro"). Those are seeded as real accounts with a market-tagged location but
 * are deliberately NOT pop-in ready — addresses are not invented here.
 */

interface SeedLocation {
  marketSlug: string
  locationType: string
  locationName?: string
  address: string | null
  city: string
  state: string
  postalCode: string | null
  county?: string
  phone?: string
  isPrimary?: boolean
}

interface SeedAccount {
  name: string
  accountType: string
  segments?: string[]
  website?: string
  isNational: boolean
  hqCity?: string
  hqState?: string
  locations: SeedLocation[]
}

const DEN = (
  address: string | null,
  city: string,
  postalCode: string | null,
  county: string,
  locationType = "office",
  locationName?: string,
): SeedLocation => ({
  marketSlug: "denver",
  locationType,
  locationName,
  address,
  city,
  state: "CO",
  postalCode,
  county,
})

const COS = (
  address: string | null,
  postalCode: string | null,
  locationType = "office",
  locationName?: string,
): SeedLocation => ({
  marketSlug: "colorado_springs",
  locationType,
  locationName,
  address,
  city: "Colorado Springs",
  state: "CO",
  postalCode,
  county: "El Paso",
})

const NOCO = (
  address: string | null,
  city: string,
  postalCode: string | null,
  county: string,
  locationType = "office",
  locationName?: string,
): SeedLocation => ({
  marketSlug: "fort_collins",
  locationType,
  locationName,
  address,
  city,
  state: "CO",
  postalCode,
  county,
})

export const SEED_ACCOUNTS: SeedAccount[] = [
  // ---- Denver: property managers, national -------------------------------
  { name: "CBRE", accountType: "property_manager", website: "cbre.com", isNational: true, hqCity: "Dallas", hqState: "TX",
    locations: [DEN("1225 17th St Ste 3200", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "JLL", accountType: "property_manager", website: "jll.com", isNational: true, hqCity: "Chicago", hqState: "IL",
    locations: [DEN("1225 17th St Ste 1900", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Cushman & Wakefield", accountType: "property_manager", website: "cushmanwakefield.com", isNational: true, hqCity: "Chicago", hqState: "IL",
    locations: [
      DEN("1401 Lawrence St Ste 1100", "Denver", "80202", "Denver", "regional_office", "Denver Office"),
      COS(null, null, "branch_office", "Colorado Springs Office"),
    ] },
  { name: "Newmark", accountType: "property_manager", website: "nmrk.com", isNational: true, hqCity: "New York", hqState: "NY",
    locations: [DEN("1800 Larimer St Ste 1700", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Colliers International", accountType: "property_manager", website: "colliers.com", isNational: true,
    locations: [DEN("4643 S Ulster St Ste 1000", "Denver", "80237", "Denver", "regional_office", "Denver Office")] },
  { name: "Transwestern", accountType: "property_manager", website: "transwestern.com", isNational: true,
    locations: [DEN("4643 S Ulster St Ste 1500", "Denver", "80237", "Denver", "regional_office", "Denver Office")] },
  { name: "Stream Realty Partners", accountType: "property_manager", website: "streamrealty.com", isNational: true,
    locations: [DEN("1600 Broadway Ste 2600", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },

  // ---- Denver: property managers, local ----------------------------------
  { name: "NAI Shames Makovsky", accountType: "property_manager", website: "shamesmakovsky.com", isNational: false,
    locations: [DEN("1400 Glenarm Pl Ste 100", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Dunton Commercial", accountType: "property_manager", website: "duntoncommercial.com", isNational: false,
    locations: [DEN("871 Alton Way", "Denver", "80230", "Denver", "headquarters")] },
  { name: "Vector Property Services", accountType: "property_manager", website: "vectorps.com", isNational: false,
    locations: [DEN("303 E 17th Ave Ste 400", "Denver", "80203", "Denver", "headquarters")] },
  { name: "Fuller Real Estate", accountType: "property_manager", website: "fullerre.com", isNational: false,
    locations: [DEN("5300 DTC Pkwy Ste 100", "Greenwood Village", "80111", "Arapahoe", "headquarters")] },
  { name: "Pinnacle Real Estate Advisors", accountType: "property_manager", website: "pinnaclerea.com", isNational: false,
    locations: [DEN("1550 Market St Ste 325", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Unique Properties", accountType: "property_manager", website: "uniqueprop.com", isNational: false,
    locations: [DEN("400 S Broadway", "Denver", "80209", "Denver", "headquarters")] },

  // ---- Denver: multifamily ------------------------------------------------
  { name: "Greystar", accountType: "multifamily_manager", segments: ["multifamily"], website: "greystar.com", isNational: true, hqCity: "Charleston", hqState: "SC",
    locations: [DEN(null, "Denver", null, "Denver", "regional_office", "Denver Office")] },
  { name: "Cardinal Group Companies", accountType: "multifamily_manager", segments: ["multifamily"], website: "cardinalgroup.com", isNational: true,
    locations: [DEN("1550 Wewatta St 2nd Fl", "Denver", "80202", "Denver", "headquarters")] },
  { name: "RedPeak Properties", accountType: "multifamily_manager", segments: ["multifamily"], website: "redpeakliving.com", isNational: false,
    locations: [DEN("375 S Broadway", "Denver", "80209", "Denver", "headquarters")] },
  { name: "Griffis Residential", accountType: "multifamily_manager", segments: ["multifamily"], website: "griffisresidential.com", isNational: false,
    locations: [DEN("4890 Riverbend Rd", "Boulder", "80301", "Boulder", "headquarters")] },
  { name: "Laramar Group", accountType: "multifamily_manager", segments: ["multifamily"], website: "laramargroup.com", isNational: true,
    locations: [DEN("1490 Lafayette St Ste 202", "Denver", "80218", "Denver", "headquarters")] },
  { name: "Monarch Investment and Management Group", accountType: "multifamily_manager", segments: ["multifamily"], website: "monarchinvestment.com", isNational: true,
    locations: [DEN("6 Inverness Ct E Ste 130", "Englewood", "80112", "Arapahoe", "headquarters")] },

  // ---- Denver: HOA management --------------------------------------------
  { name: "Associa Colorado", accountType: "hoa_manager", website: "associacolorado.com", isNational: true,
    locations: [DEN(null, "Denver", null, "Denver", "regional_office", "Denver Metro")] },
  { name: "FirstService Residential Colorado", accountType: "hoa_manager", website: "fsresidential.com", isNational: true,
    locations: [DEN(null, "Denver", null, "Denver", "regional_office", "Denver Metro")] },
  { name: "CAP Management", accountType: "hoa_manager", website: "capmanagement.com", isNational: false,
    locations: [DEN("2100 S Ash St", "Denver", "80222", "Denver", "headquarters")] },
  { name: "ACCU Inc", accountType: "hoa_manager", website: "accuinc.com", isNational: false,
    locations: [DEN(null, "Denver", null, "Denver", "headquarters", "Denver Metro")] },
  { name: "Goodwin & Company", accountType: "hoa_manager", website: "goodwin-co.com", isNational: true,
    locations: [DEN(null, "Denver", null, "Denver", "regional_office", "Denver Metro")] },

  // ---- General contractors ------------------------------------------------
  { name: "Hensel Phelps", accountType: "general_contractor", website: "henselphelps.com", isNational: true, hqCity: "Greeley", hqState: "CO",
    locations: [NOCO("420 6th Ave", "Greeley", "80631", "Weld", "headquarters", "Corporate HQ")] },
  { name: "Mortenson", accountType: "general_contractor", website: "mortenson.com", isNational: true, hqCity: "Minneapolis", hqState: "MN",
    locations: [DEN("1621 18th St Ste 400", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "JE Dunn Construction", accountType: "general_contractor", website: "jedunn.com", isNational: true, hqCity: "Kansas City", hqState: "MO",
    locations: [DEN("2000 S Colorado Blvd Tower 1 Ste 12000", "Denver", "80222", "Denver", "regional_office", "Denver Office")] },
  { name: "PCL Construction", accountType: "general_contractor", website: "pcl.com", isNational: true,
    locations: [DEN("2000 S Colorado Blvd Ste 2-1000", "Denver", "80222", "Denver", "regional_office", "Denver Office")] },
  { name: "Swinerton", accountType: "general_contractor", website: "swinerton.com", isNational: true,
    locations: [DEN("1200 17th St Ste 1400", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Turner Construction", accountType: "general_contractor", website: "turnerconstruction.com", isNational: true, hqCity: "New York", hqState: "NY",
    locations: [DEN("1225 17th St Ste 1400", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Saunders Construction", accountType: "general_contractor", website: "saundersinc.com", isNational: false,
    locations: [DEN("6950 S Potomac St", "Centennial", "80112", "Arapahoe", "headquarters")] },
  { name: "GH Phipps Construction", accountType: "general_contractor", website: "ghphipps.com", isNational: false,
    locations: [DEN("5995 Greenwood Plaza Blvd Ste 100", "Greenwood Village", "80111", "Arapahoe", "headquarters")] },
  { name: "Haselden Construction", accountType: "general_contractor", website: "haselden.com", isNational: false,
    locations: [DEN("6950 S Potomac St", "Centennial", "80112", "Arapahoe", "headquarters")] },
  { name: "Adolfson & Peterson Construction", accountType: "general_contractor", website: "a-p.com", isNational: true,
    locations: [DEN("4600 S Ulster St Ste 700", "Denver", "80237", "Denver", "regional_office", "Denver Office")] },
  { name: "Milender White", accountType: "general_contractor", website: "milenderwhite.com", isNational: false,
    locations: [DEN("1660 17th St Ste 200", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Catamount Constructors", accountType: "general_contractor", website: "catamountinc.com", isNational: false,
    locations: [DEN("8000 S Lincoln St Ste 201", "Littleton", "80122", "Arapahoe", "headquarters")] },

  // ---- Architects ---------------------------------------------------------
  { name: "Fentress Architects", accountType: "architect", website: "fentressarchitects.com", isNational: true,
    locations: [DEN("421 Broadway", "Denver", "80203", "Denver", "headquarters")] },
  { name: "Tryba Architects", accountType: "architect", website: "trybaarchitects.com", isNational: false,
    locations: [DEN("1620 Market St Ste 4W", "Denver", "80202", "Denver", "headquarters")] },
  { name: "OZ Architecture", accountType: "architect", website: "ozarch.com", isNational: false,
    locations: [DEN("3003 Larimer St", "Denver", "80205", "Denver", "headquarters")] },
  { name: "Davis Partnership Architects", accountType: "architect", website: "davispartnership.com", isNational: false,
    locations: [DEN("2901 Blake St Ste 100", "Denver", "80205", "Denver", "headquarters")] },
  { name: "4240 Architecture", accountType: "architect", website: "4240architecture.com", isNational: false,
    locations: [DEN("3507 Ringsby Ct Ste 117", "Denver", "80216", "Denver", "headquarters")] },
  { name: "Gensler", accountType: "architect", website: "gensler.com", isNational: true, hqCity: "San Francisco", hqState: "CA",
    locations: [DEN("1625 Broadway Ste 1100", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Perkins&Will", accountType: "architect", website: "perkinswill.com", isNational: true, hqCity: "Chicago", hqState: "IL",
    locations: [DEN("1616 17th St Ste 271", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Ware Malcomb", accountType: "architect", website: "waremalcomb.com", isNational: true,
    locations: [DEN("990 S Broadway Ste 240", "Denver", "80209", "Denver", "regional_office", "Denver Office")] },
  { name: "KEPHART", accountType: "architect", website: "kephart.com", isNational: false,
    locations: [DEN("2555 Walnut St", "Denver", "80205", "Denver", "headquarters")] },

  // ---- Facility management ------------------------------------------------
  { name: "ABM Industries", accountType: "facility_manager", website: "abm.com", isNational: true, hqCity: "New York", hqState: "NY",
    locations: [DEN("1600 Broadway Ste 1600", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Denver Commercial Property Services", accountType: "facility_manager", website: "dcpsinc.com", isNational: false,
    locations: [DEN("8480 E 40th Ave", "Denver", "80238", "Denver", "headquarters")] },

  // ---- Institutional owners ----------------------------------------------
  { name: "Prologis", accountType: "institutional_owner", segments: ["industrial"], website: "prologis.com", isNational: true, hqCity: "San Francisco", hqState: "CA",
    locations: [DEN("1800 Wazee St Ste 500", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "Aimco", accountType: "institutional_owner", segments: ["multifamily"], website: "aimco.com", isNational: true,
    locations: [DEN("4582 S Ulster St Ste 1100", "Denver", "80237", "Denver", "headquarters")] },
  { name: "UDR", accountType: "institutional_owner", segments: ["multifamily"], website: "udr.com", isNational: true,
    locations: [DEN("1745 Shea Center Dr Ste 200", "Highlands Ranch", "80129", "Douglas", "headquarters")] },
  { name: "EverWest Real Estate Investors", accountType: "institutional_owner", website: "everwest.com", isNational: true,
    locations: [DEN("1099 18th St Ste 2900", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Etkin Johnson Real Estate Partners", accountType: "institutional_owner", segments: ["industrial"], website: "etkinjohnson.com", isNational: false,
    locations: [DEN("1512 Larimer St Ste 325", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Shea Properties", accountType: "institutional_owner", website: "sheaproperties.com", isNational: true,
    locations: [DEN("6400 S Fiddlers Green Cir Ste 1800", "Greenwood Village", "80111", "Arapahoe", "regional_office")] },
  { name: "Koelbel and Company", accountType: "developer", website: "koelbelco.com", isNational: false,
    locations: [DEN("5291 E Yale Ave", "Denver", "80222", "Denver", "headquarters")] },
  { name: "Confluent Development", accountType: "developer", website: "confluentdev.com", isNational: false,
    locations: [DEN("1610 Wynkoop St Ste 400", "Denver", "80202", "Denver", "headquarters")] },

  // ---- Hospitality --------------------------------------------------------
  { name: "Sage Hospitality Group", accountType: "hospitality_group", segments: ["hospitality"], website: "sagehospitalitygroup.com", isNational: true,
    locations: [DEN("1575 Welton St Ste 300", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Stonebridge Companies", accountType: "hospitality_group", segments: ["hospitality"], website: "sbcos.com", isNational: true,
    locations: [DEN("4949 S Niagara St Ste 300", "Denver", "80237", "Denver", "headquarters")] },

  // ---- Insurance ----------------------------------------------------------
  { name: "IMA Financial Group", accountType: "insurance_broker", website: "imacorp.com", isNational: true,
    locations: [DEN("1705 17th St Ste 100", "Denver", "80202", "Denver", "headquarters")] },
  { name: "Lockton Companies", accountType: "insurance_broker", website: "lockton.com", isNational: true, hqCity: "Kansas City", hqState: "MO",
    locations: [DEN("8110 E Union Ave Ste 700", "Denver", "80237", "Denver", "regional_office", "Denver Office")] },
  { name: "Marsh McLennan Agency", accountType: "insurance_broker", website: "marshmma.com", isNational: true,
    locations: [DEN("1225 17th St Ste 1300", "Denver", "80202", "Denver", "regional_office", "Denver Office")] },
  { name: "CCIG", accountType: "insurance_broker", website: "thinkccig.com", isNational: false,
    locations: [DEN("6300 S Syracuse Way Ste 700", "Centennial", "80111", "Arapahoe", "headquarters")] },

  // ---- Healthcare ---------------------------------------------------------
  { name: "UCHealth", accountType: "healthcare_system", segments: ["healthcare"], website: "uchealth.org", isNational: false,
    locations: [
      DEN("12401 E 17th Ave", "Aurora", "80045", "Adams", "headquarters", "Anschutz Medical Campus"),
      COS(null, null, "managed_property_office", "Memorial Hospital"),
      NOCO("1024 S Lemay Ave", "Fort Collins", "80524", "Larimer", "managed_property_office", "Poudre Valley Hospital"),
    ] },
  { name: "HCA HealthONE", accountType: "healthcare_system", segments: ["healthcare"], website: "healthonecares.com", isNational: true,
    locations: [DEN("4900 S Monaco St", "Denver", "80237", "Denver", "regional_office")] },
  { name: "Intermountain Health", accountType: "healthcare_system", segments: ["healthcare"], website: "intermountainhealthcare.org", isNational: true,
    locations: [DEN("1375 E 19th Ave", "Denver", "80218", "Denver", "regional_office")] },
  { name: "Denver Health", accountType: "healthcare_system", segments: ["healthcare"], website: "denverhealth.org", isNational: false,
    locations: [DEN("777 Bannock St", "Denver", "80204", "Denver", "headquarters")] },
  { name: "National Jewish Health", accountType: "healthcare_system", segments: ["healthcare"], website: "nationaljewish.org", isNational: false,
    locations: [DEN("1400 Jackson St", "Denver", "80206", "Denver", "headquarters")] },

  // ---- Education ----------------------------------------------------------
  { name: "University of Denver", accountType: "education", segments: ["education"], website: "du.edu", isNational: false,
    locations: [DEN("2199 S University Blvd", "Denver", "80208", "Denver", "headquarters", "Main Campus")] },
  { name: "Denver Public Schools", accountType: "education", segments: ["education"], website: "dpsk12.org", isNational: false,
    locations: [DEN("1860 Lincoln St", "Denver", "80203", "Denver", "headquarters", "Administration")] },
  { name: "University of Colorado Anschutz", accountType: "education", segments: ["education"], website: "cuanschutz.edu", isNational: false,
    locations: [DEN("13001 E 17th Pl", "Aurora", "80045", "Adams", "headquarters", "Anschutz Campus")] },
  { name: "Metropolitan State University of Denver", accountType: "education", segments: ["education"], website: "msudenver.edu", isNational: false,
    locations: [DEN("890 Auraria Pkwy", "Denver", "80204", "Denver", "headquarters", "Auraria Campus")] },

  // ---- Colorado Springs ---------------------------------------------------
  { name: "GE Johnson Construction", accountType: "general_contractor", website: "gejohnson.com", isNational: false,
    locations: [COS("25 N Cascade Ave Ste 400", "80903", "headquarters")] },
  { name: "Nunn Construction", accountType: "general_contractor", website: "nunnconstruction.com", isNational: false,
    locations: [COS(null, null, "headquarters")] },
  { name: "Bryan Construction", accountType: "general_contractor", website: "bryanconstruction.com", isNational: false,
    locations: [COS("1875 Aeroplaza Dr", "80916", "headquarters")] },
  { name: "Colarelli Construction", accountType: "general_contractor", website: "colarelli.com", isNational: false,
    locations: [COS(null, null, "headquarters")] },
  { name: "Griffis/Blessing", accountType: "property_manager", website: "griffisblessing.com", isNational: false,
    locations: [COS("2 N Nevada Ave Ste 1000", "80903", "headquarters")] },
  { name: "Olive Real Estate Group", accountType: "property_manager", website: "olivereg.com", isNational: false,
    locations: [COS("102 N Cascade Ave Ste 550", "80903", "headquarters")] },
  { name: "Hoff & Leigh", accountType: "property_manager", website: "hoffleigh.com", isNational: false,
    locations: [COS("102 E Pikes Peak Ave Ste 200", "80903", "headquarters")] },
  { name: "CommonSpirit Health Penrose-St Francis", accountType: "healthcare_system", segments: ["healthcare"], website: "commonspirit.org", isNational: true,
    locations: [COS(null, null, "regional_office")] },
  { name: "Colorado College", accountType: "education", segments: ["education"], website: "coloradocollege.edu", isNational: false,
    locations: [COS("14 E Cache La Poudre St", "80903", "headquarters", "Main Campus")] },
  { name: "University of Colorado Colorado Springs", accountType: "education", segments: ["education"], website: "uccs.edu", isNational: false,
    locations: [COS("1420 Austin Bluffs Pkwy", "80918", "headquarters", "Main Campus")] },

  // ---- Fort Collins / Northern Colorado -----------------------------------
  { name: "Brinkman Construction", accountType: "general_contractor", website: "brinkmanconstruction.com", isNational: false,
    locations: [NOCO("3003 E Harmony Rd Ste 300", "Fort Collins", "80528", "Larimer", "headquarters")] },
  { name: "Dohn Construction", accountType: "general_contractor", website: "dohnconstruction.com", isNational: false,
    locations: [NOCO("2860 E Harmony Rd Ste 100", "Fort Collins", "80528", "Larimer", "headquarters")] },
  { name: "Heath Construction", accountType: "general_contractor", website: "heathconstruction.com", isNational: false,
    locations: [NOCO("1000 Centre Ave", "Fort Collins", "80526", "Larimer", "headquarters")] },
  { name: "Roche Constructors", accountType: "general_contractor", website: "rocheconstructors.com", isNational: false,
    locations: [NOCO("361 71st Ave", "Greeley", "80634", "Weld", "headquarters")] },
  { name: "Realtec Commercial Real Estate", accountType: "property_manager", website: "realtec.com", isNational: false,
    locations: [NOCO("255 E Monroe Dr", "Fort Collins", "80525", "Larimer", "headquarters")] },
  { name: "Waypoint Real Estate", accountType: "property_manager", website: "waypointrealestate.com", isNational: false,
    locations: [NOCO(null, "Fort Collins", null, "Larimer", "headquarters")] },
  { name: "Colorado State University", accountType: "education", segments: ["education"], website: "colostate.edu", isNational: false,
    locations: [NOCO(null, "Fort Collins", "80523", "Larimer", "headquarters", "Main Campus")] },
  { name: "Banner Health North Colorado Medical Center", accountType: "healthcare_system", segments: ["healthcare"], website: "bannerhealth.com", isNational: true,
    locations: [NOCO("1801 16th St", "Greeley", "80631", "Weld", "managed_property_office")] },
  { name: "Poudre School District", accountType: "education", segments: ["education"], website: "psdschools.org", isNational: false,
    locations: [NOCO("2407 LaPorte Ave", "Fort Collins", "80521", "Larimer", "headquarters", "Administration")] },
]

const SOURCE_SLUG = "manual_seed"

export const manualSeedAdapter: SourceAdapter = {
  slug: SOURCE_SLUG,
  name: "Manual Seed — Front Range anchor accounts",
  sourceType: "manual",
  supportedMarkets: ["denver", "colorado_springs", "fort_collins"],

  async run(ctx: RunContext): Promise<AdapterResult> {
    const result = { ...emptyResult(), metadata: {} as Record<string, unknown> }
    let locationsCreated = 0
    let locationsUpdated = 0
    let withoutAddress = 0
    const addresslessNames: string[] = []

    const inMarket = SEED_ACCOUNTS.filter((a) =>
      a.locations.some((l) => l.marketSlug === ctx.marketSlug),
    )
    const slice = ctx.limit ? inMarket.slice(0, ctx.limit) : inMarket

    ctx.log(`${slice.length} seed accounts have a location in ${ctx.marketSlug}`)

    for (const seed of slice) {
      result.seen += 1
      const locs = seed.locations.filter((l) => l.marketSlug === ctx.marketSlug)

      // Account-level address mirrors the account's canonical (first) location,
      // and only while running that location's market — otherwise the second
      // market's run would overwrite the HQ address with a branch address.
      const canonical = seed.locations[0]
      const canonicalHere = canonical.marketSlug === ctx.marketSlug

      if (ctx.dryRun) {
        ctx.log(`  [dry] ${seed.name} (+${locs.length} location${locs.length === 1 ? "" : "s"})`)
        result.skipped += 1
        continue
      }

      try {
        const account = await upsertAccount(ctx.supabase, {
          name: seed.name,
          account_type: seed.accountType,
          segments: seed.segments ?? [],
          website: seed.website ?? null,
          is_national: seed.isNational,
          is_local_office: !seed.isNational,
          hq_city: seed.hqCity ?? null,
          hq_state: seed.hqState ?? null,
          region_slug: "colorado_front_range",
          address: canonicalHere ? canonical.address : null,
          city: canonicalHere ? canonical.city : null,
          state: "CO",
          postal_code: canonicalHere ? canonical.postalCode : null,
          county: canonicalHere ? (canonical.county ?? null) : null,
          market_slug: canonicalHere ? canonical.marketSlug : null,
          primary_source_slug: SOURCE_SLUG,
          source_record_id: seed.name,
          confidence: 0.95,
          is_verified: true,
        })

        if (account.created) result.created += 1
        else result.updated += 1

        for (const loc of locs) {
          if (!loc.address) {
            withoutAddress += 1
            addresslessNames.push(`${seed.name} (${loc.city})`)
          }
          const outcome = await upsertAccountLocation(ctx.supabase, account.id, {
            location_type: loc.locationType,
            location_name: loc.locationName ?? null,
            address: loc.address,
            city: loc.city,
            state: loc.state,
            postal_code: loc.postalCode,
            county: loc.county ?? null,
            market_slug: loc.marketSlug,
            region_slug: "colorado_front_range",
            phone: loc.phone ?? null,
            is_active: true,
            primary_source_slug: SOURCE_SLUG,
            confidence: 0.95,
            is_verified: true,
          })
          if (outcome.created) locationsCreated += 1
          else locationsUpdated += 1
        }
      } catch (e) {
        result.errors.push(`${seed.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    result.metadata = {
      locations_created: locationsCreated,
      locations_updated: locationsUpdated,
      locations_without_street_address: withoutAddress,
      addressless: addresslessNames,
    }

    ctx.log(
      `locations: ${locationsCreated} created, ${locationsUpdated} updated, ` +
        `${withoutAddress} without a street address`,
    )
    return result
  },
}
