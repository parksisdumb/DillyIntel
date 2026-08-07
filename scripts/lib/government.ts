/**
 * Owner-of-record exclusion test.
 *
 * THE PRINCIPLE (revised 2026-08-06):
 *
 *   The test is "does this entity own a roof someone has to replace",
 *   NOT "is this entity a government".
 *
 *   BLOCK — entities that hold land, not buildings: transportation
 *   departments, water and sanitation districts, metro districts holding open
 *   space, natural resources agencies, right-of-way holders.
 *
 *   KEEP — entities that own and maintain commercial buildings: schools,
 *   hospitals, universities, municipal facilities with actual structures.
 *
 * The earlier framing blocked by legal form and cost real portfolios: Denver
 * Health (25 parcels) was excluded because its legal name ends "HOSPITAL
 * AUTHORITY", and Denver Public Schools (179 parcels, 10.8M sqft) because it
 * files as "SCHOOL DISTRICT NO 1". Both own enormous roof area. A roofing
 * company needs to know those buildings exist; whether to chase public bids is
 * a sales decision, not a data one.
 *
 * SCOPE: calibrated for assessor OWNER names, where "METRO" means a
 * metropolitan district and "WATER" means a water district. These patterns
 * over-match ordinary company names — "Metro Home Builders LLC", "McGrane
 * Water Engineering LLC" are businesses. Only apply to accounts derived from
 * parcel ownership.
 */

/** Entities that hold land or infrastructure rather than commercial buildings. */
const GOVERNMENT_PATTERNS = [
  /\bCOUNTY\b/, /\bDISTRICT\b/, /\bSTATE OF\b/,

  // NARROWED. The bare-word forms caught retailers and REITs:
  //   DEPARTMENT  -> Kohl's Department Stores (1,046,983 sqft), Macy's
  //   GOVERNMENT  -> Government Properties Income Trust (904,874 sqft)
  //   METRO       -> YMCA of Metro Denver (432,827 sqft), Metro Home Builders
  // U S was dropped entirely: it caught U S Retail Partners (1,320,393 sqft)
  // and U S West Communications, while UNITED STATES already covers the
  // federal case.
  /\bDEPARTMENT OF\b/, /\bDEPT\b/, /\bGOVERNMENT OF\b/, /^UNITED STATES\b/,
  /\bMETRO DISTRICT\b/, /\bMETROPOLITAN DISTRICT\b/,

  // Narrowing GOVERNMENT to "GOVERNMENT OF" and dropping "U S " left plain
  // "U S GOVERNMENT" (275 parcels) matching nothing. Named explicitly rather
  // than reinstating the bare words, which caught Government Properties Income
  // Trust and U S Retail Partners.
  /\bU S GOVERNMENT\b/, /\bUS GOVERNMENT\b/, /\bUNITED STATES GOVERNMENT\b/,
  /\bFEDERAL GOVERNMENT\b/,

  /\bAUTHORITY\b/, /\bCOMMISSIONERS\b/, /\bMUNICIPAL\b/,
  /\bPARKS\b/, /\bRECREATION DIST/, /\bWATER\b/, /\bSANITATION\b/,
  /\bFIRE PROTECTION\b/, /\bNATURAL RESOURCES\b/,
  /\bBOARD OF EDUCATION\b/, /\bURBAN RENEWAL\b/,

  // Unanchored: several assessors invert the name — "LOVELAND CITY OF",
  // "FORT COLLINS CITY OF", "ESTES PARK TOWN OF". A ^-anchored rule missed
  // them, and Loveland reached rank 16 of the dataset as an institutional
  // owner with 64 parcels.
  /\bCITY OF\b/, /\bTOWN OF\b/,
]

/**
 * Entities that DO own commercial buildings, exempted from the patterns above.
 *
 * Each of these matches a government pattern by legal form while being a real
 * buyer with a capital budget and a facilities department.
 */
const BUILDING_OWNER_EXCEPTIONS = [
  // Higher education
  /\bREGENTS\b/, /\bUNIVERSITY\b/, /\bCOLLEGE\b/, /\bCOLORADO SEMINARY\b/,
  /\bCOMMUNITY COLLEGE\b/, /\bSTATE UNIVERSITY\b/, /\bBOARD OF GOVERNORS\b/,

  // Healthcare. "AUTHORITY" and "DISTRICT" are legal wrappers here, not
  // procurement models — Denver Health & Hospital Authority runs a hospital.
  /\bHOSPITAL AUTHORITY\b/, /\bHEALTH AUTHORITY\b/,
  /\bHOSPITAL DISTRICT\b/, /\bHEALTH DISTRICT\b/,
  /\bHOSPITAL\b/, /\bMEDICAL CENTER\b/,

  // K-12 and libraries own substantial building stock. Tagged
  // 'public_education' so reps can filter public-bid work if they choose.
  // Bare SCHOOL is included so private schools ("EVERGREEN COUNTY DAY SCHOOL",
  // 341,510 sqft) are not caught by the COUNTY pattern.
  /\bSCHOOL\b/, /\bPUBLIC SCHOOLS\b/, /\bLIBRARY\b/,

  // Public bodies that own major commercial roofs. Kept per the principle and
  // tagged 'public_authority' so reps can filter public-bid work by choice.
  //   Metropolitan Football Stadium District — Empower Field, 1.7M sqft
  //   Denver Convention Center Hotel Authority — 1.0M sqft
  //   Housing authorities — apartment buildings, 3.1M sqft in Denver alone
  /\bSTADIUM\b/, /\bCONVENTION CENTER\b/, /\bHOUSING AUTHORITY\b/, /\bHOUSING AUTH\b/,
]

export function isGovernmentOwner(name: string): boolean {
  const n = (name ?? "").toUpperCase()
  if (BUILDING_OWNER_EXCEPTIONS.some((r) => r.test(n))) return false
  return GOVERNMENT_PATTERNS.some((r) => r.test(n))
}

/** Owners kept by an exception — tagged so reps can filter public-bid work. */
export function publicEntityTag(name: string): string | null {
  const n = (name ?? "").toUpperCase()
  if (/\bSCHOOL DIST/.test(n) || /\bPUBLIC SCHOOLS\b/.test(n) || /\bBOARD OF EDUCATION\b/.test(n)) {
    return "public_education"
  }
  if (/\bREGENTS\b/.test(n) || /\bSTATE UNIVERSITY\b/.test(n) || /\bCOMMUNITY COLLEGE\b/.test(n) ||
      /\bBOARD OF GOVERNORS\b/.test(n)) {
    return "public_education"
  }
  if (/\bLIBRARY\b/.test(n) || /\bSCHOOL\b/.test(n)) return "public_education"
  if (/\bSTADIUM\b/.test(n) || /\bCONVENTION CENTER\b/.test(n) || /\bHOUSING AUTH/.test(n)) {
    return "public_authority"
  }
  if (/\bHOSPITAL\b/.test(n) || /\bHEALTH AUTHORITY\b/.test(n) || /\bMEDICAL CENTER\b/.test(n)) {
    return "public_health"
  }
  return null
}

/** Exposed for the blocklist audit. */
export const AUDIT_PATTERNS = GOVERNMENT_PATTERNS
export const AUDIT_EXCEPTIONS = BUILDING_OWNER_EXCEPTIONS
