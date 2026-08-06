/**
 * Government owner detection.
 *
 * Lives in lib/ rather than beside a maintenance script because two jobs need
 * it, and importing it from a script whose main() runs on module load silently
 * re-executed that entire job.
 *
 * SCOPE: these patterns are calibrated for assessor OWNER-OF-RECORD names,
 * where "METRO" means a metropolitan district and "WATER" means a water
 * district. They over-match ordinary company names — "Metro Home Builders LLC",
 * "McGrane Water Engineering LLC", "North Metro Insurance Inc" are all
 * businesses. Only apply this to accounts derived from parcel ownership.
 *
 * Coverage was measured, not assumed. Against Douglas County's 11,657 exempt
 * parcels: a 6-pattern list caught 1.3%; this list catches 97%. The volume is
 * in special districts, which share no naming convention with "city" or
 * "county".
 */
const GOVERNMENT_PATTERNS = [
  /\bCOUNTY\b/, /\bDISTRICT\b/, /\bSTATE OF\b/,
  /\bDEPARTMENT\b/, /\bDEPT\b/, /\bGOVERNMENT\b/, /^UNITED STATES\b/,
  /\bAUTHORITY\b/, /\bCOMMISSIONERS\b/, /\bMUNICIPAL\b/, /\bMETRO\b/,
  /\bU S \b/, /\bPARKS\b/, /\bRECREATION DIST/, /\bWATER\b/, /\bSANITATION\b/,
  /\bFIRE PROTECTION\b/, /\bLIBRARY\b/, /\bHOUSING AUTH/, /\bNATURAL RESOURCES\b/,
  /\bBOARD OF EDUCATION\b/,

  // UNANCHORED on purpose. Several assessors invert the name — "LOVELAND CITY
  // OF", "FORT COLLINS CITY OF", "ESTES PARK TOWN OF" — so a ^-anchored rule
  // misses them. Loveland reached rank 16 of the whole dataset that way, typed
  // as an institutional owner with 64 parcels.
  /\bCITY OF\b/, /\bTOWN OF\b/,

  // Abbreviated forms the data actually uses. "SCHOOL DISTRICT" misses
  // "SCHOOL DIST NO.28"; "AUTHORITY" misses "URBAN RENEWAL AUTH".
  /\bSCHOOL DIST\b/, /\bURBAN RENEWAL\b/,
]

/**
 * Universities are institutional owners, not government.
 *
 * They buy roofing through facilities management against capital budgets rather
 * than legislative procurement — the same posture as the University of Denver,
 * which is kept. K-12 school districts stay blocked; their procurement really
 * is different.
 */
const UNIVERSITY_EXCEPTIONS = [
  /\bREGENTS\b/, /\bUNIVERSITY\b/, /\bCOLLEGE\b/, /\bCOLORADO SEMINARY\b/,
  /\bCOMMUNITY COLLEGE\b/, /\bSTATE UNIVERSITY\b/, /\bBOARD OF GOVERNORS\b/,
]

export function isGovernmentOwner(name: string): boolean {
  const n = (name ?? "").toUpperCase()
  if (UNIVERSITY_EXCEPTIONS.some((r) => r.test(n))) return false
  return GOVERNMENT_PATTERNS.some((r) => r.test(n))
}
