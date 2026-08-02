/**
 * Two-tier name normalization.
 *
 * Tier 1 (normalizeName) strips only legal form — "Acme Roofing LLC" and
 * "Acme Roofing, Inc." become the same key. It is safe enough to use as a
 * unique-ish identity and is what accounts.normalized_name stores.
 *
 * Tier 2 (normalizeToCore) additionally strips descriptive industry words and
 * permit-desk junk, reducing a name to its distinctive core. It is LOSSY and
 * deliberately over-merges: "PCL Construction Services Inc" and "PCL Capital
 * Holdings" both reduce to "PCL". Never use it as a unique key — only as a
 * candidate generator that a later check (city, state, distinctive token) must
 * confirm.
 */

/** Legal-form suffixes. Removing these never changes which company is meant. */
const LEGAL_SUFFIXES = [
  "LLC", "L L C", "LLP", "L L P", "LP", "PLLC", "PC", "PA",
  "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY",
  "LTD", "LIMITED", "GMBH", "NV", "SA",
]

/**
 * Descriptive industry words.
 *
 * These carry meaning but not identity: nearly every general contractor in the
 * corpus contains CONSTRUCTION, so it cannot distinguish one from another.
 */
const DESCRIPTIVE_WORDS = [
  "CONSTRUCTION", "CONSTRUCTORS", "BUILDERS", "BUILDING", "CONTRACTING", "CONTRACTORS",
  "SERVICES", "SERVICE", "GROUP", "COMPANY", "ENTERPRISES", "PROPERTIES", "PROPERTY",
  "MANAGEMENT", "REALTY", "REAL", "ESTATE", "DEVELOPMENT", "DEVELOPERS",
  "PARTNERS", "PARTNERSHIP", "ASSOCIATES", "HOLDINGS", "INVESTMENTS", "INVESTMENT",
  "CAPITAL", "VENTURES", "SOLUTIONS", "SYSTEMS", "INDUSTRIES", "INTERNATIONAL",
  "NATIONAL", "AMERICA", "AMERICAN", "USA", "INC", "LLC",
]

/**
 * Words too common to prove identity on their own.
 *
 * Used by the distinctive-token rule: two names sharing only "MOUNTAIN" or
 * "COLORADO" are not evidence of the same company in a Colorado dataset.
 */
const COMMON_TOKENS = new Set([
  ...LEGAL_SUFFIXES,
  ...DESCRIPTIVE_WORDS,
  "COLORADO", "DENVER", "ROCKY", "MOUNTAIN", "MOUNTAINS", "FRONT", "RANGE", "WEST",
  "WESTERN", "EAST", "EASTERN", "NORTH", "NORTHERN", "SOUTH", "SOUTHERN", "CENTRAL",
  "UNITED", "GENERAL", "PREMIER", "PREMIUM", "QUALITY", "ADVANCED", "ELITE", "PRO",
  "PROFESSIONAL", "CUSTOM", "COMPLETE", "TOTAL", "FIRST", "NEW", "OLD", "GREAT",
  "BEST", "SUPERIOR", "SUMMIT", "PEAK", "PINNACLE", "ALPINE", "AND", "OF", "THE",
])

const ROMAN_NUMERAL = /^(?=[MDCLXVI])M*(C[MD]|D?C{0,3})(X[CL]|L?X{0,3})(I[XV]|V?I{0,3})$/

/** Cut everything from the first permit-desk marker onward. */
function stripDeskJunk(input: string): string {
  const markers = ["ATTN:", "ATTN ", "C/O", "C\\O", "DBA", "D/B/A", "%"]
  let out = input
  for (const m of markers) {
    const i = out.toUpperCase().indexOf(m)
    if (i > 0) out = out.slice(0, i)
  }
  return out
}

function baseClean(name: string): string {
  return name
    .toUpperCase()
    .replace(/[.,'’"()]/g, "")
    .replace(/[^A-Z0-9&\- ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** Tier 1 — legal form only. Matches accounts.normalized_name. */
export function normalizeName(name: string): string {
  const cleaned = baseClean(name)
  const kept = cleaned
    .split(" ")
    .filter((t) => t && !LEGAL_SUFFIXES.includes(t))
  return kept.join(" ").replace(/\s+/g, " ").trim()
}

/**
 * Tier 2 — reduce to the distinctive core.
 *
 *   "HENSEL PHELPS CONSTRUCTION CO"          -> "HENSEL PHELPS"
 *   "PCL CONSTRUCTION SERVICES INC"          -> "PCL"
 *   "TURNER CONSTRUCTION CO ATTN: TAX DEPT." -> "TURNER"
 *   "MILENDER WHITE CONSTRUCTION CO"         -> "MILENDER WHITE"
 *
 * Falls back to tier 1 when stripping would leave nothing — "The Building
 * Company" must not reduce to the empty string and collide with everything.
 */
export function normalizeToCore(name: string): string {
  const cleaned = baseClean(stripDeskJunk(name))
  const tokens = cleaned.split(" ").filter(Boolean)

  const kept = tokens.filter((t, idx) => {
    if (LEGAL_SUFFIXES.includes(t)) return false
    if (DESCRIPTIVE_WORDS.includes(t)) return false
    // Single letters are initials — "M A MORTENSON COMPANY" is the same firm as
    // "Mortenson", and keeping the initials drops token similarity to 0.33.
    if (t.length === 1) return false
    // Trailing numbers and roman numerals: "PHASE II", "HOLDINGS 3".
    const isLast = idx === tokens.length - 1
    if (isLast && /^\d+$/.test(t)) return false
    if (isLast && t.length <= 4 && ROMAN_NUMERAL.test(t)) return false
    return true
  })

  const core = kept.join(" ").replace(/\s+/g, " ").trim()
  return core === "" ? normalizeName(name) : core
}

export function tokenize(name: string): string[] {
  return normalizeToCore(name).split(" ").filter(Boolean)
}

/** Jaccard similarity over normalized token sets. */
export function tokenSimilarity(a: string, b: string): number {
  const A = new Set(tokenize(a))
  const B = new Set(tokenize(b))
  if (A.size === 0 || B.size === 0) return 0
  let shared = 0
  for (const t of A) if (B.has(t)) shared += 1
  const union = A.size + B.size - shared
  return union === 0 ? 0 : shared / union
}

/** A token long enough and rare enough to carry identity on its own. */
export function isDistinctiveToken(token: string): boolean {
  return token.length >= 5 && !COMMON_TOKENS.has(token)
}

export function sharedDistinctiveTokens(a: string, b: string): string[] {
  const B = new Set(tokenize(b))
  return tokenize(a).filter((t) => B.has(t) && isDistinctiveToken(t))
}

/**
 * Does this core string carry identity on its own?
 *
 * Core normalization is lossy, so an equal core is NOT sufficient evidence:
 * "Summit Properties LLC" and "Summit Capital Holdings" both reduce to
 * "SUMMIT", and "Colorado Construction Group" and "Colorado Building Services"
 * both reduce to "COLORADO". A core built entirely from common or short tokens
 * must be corroborated by city before it can be treated as a match.
 */
export function coreIsDistinctive(core: string): boolean {
  return core.split(" ").filter(Boolean).some(isDistinctiveToken)
}

/**
 * Address normalization, unchanged from Phase 2 — used as a location match key.
 */
export function normalizeAddress(address: string): string {
  return address
    .toUpperCase()
    .replace(/[.,#]/g, " ")
    .replace(/\b(STREET)\b/g, "ST")
    .replace(/\b(AVENUE)\b/g, "AVE")
    .replace(/\b(BOULEVARD)\b/g, "BLVD")
    .replace(/\b(DRIVE)\b/g, "DR")
    .replace(/\b(ROAD)\b/g, "RD")
    .replace(/\b(PLACE)\b/g, "PL")
    .replace(/\b(PARKWAY)\b/g, "PKWY")
    .replace(/\b(SUITE|STE)\b/g, "STE")
    .replace(/\b(NORTH)\b/g, "N")
    .replace(/\b(SOUTH)\b/g, "S")
    .replace(/\b(EAST)\b/g, "E")
    .replace(/\b(WEST)\b/g, "W")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}
