import type { SupabaseClient } from "@supabase/supabase-js"
import {
  coreIsDistinctive,
  isDistinctiveToken,
  normalizeName,
  normalizeToCore,
  sharedDistinctiveTokens,
  tokenSimilarity,
  tokenize,
} from "./normalize"

/**
 * Account matching cascade.
 *
 *   L1  exact normalized_name
 *   L2  alias table
 *   L3  equal core name  (requires a distinctive core OR a city match)
 *   L4  token overlap >= 0.7 with a shared distinctive token
 *   L5  no match
 *
 * The L3 city condition is not optional politeness. Core normalization is
 * lossy: "Summit Properties LLC" and "Summit Capital Holdings" both reduce to
 * "SUMMIT", as do "Colorado Construction Group" and "Colorado Building
 * Services" to "COLORADO". Without corroboration, L3 would merge unrelated
 * companies that happen to share a common word.
 */

export type MatchLevel = "L1_exact" | "L2_alias" | "L3_core" | "L4_token"

export type MatchResult = {
  accountId: string
  matchLevel: MatchLevel
  confidence: number
  matchedName: string
}

/** Returned instead of a match when candidates cannot be told apart. */
export type AmbiguousResult = {
  ambiguous: true
  level: MatchLevel
  candidates: Array<{ accountId: string; name: string; city: string | null }>
}

const LEVEL_CONFIDENCE: Record<MatchLevel, number> = {
  L1_exact: 1.0,
  L2_alias: 0.95,
  L3_core: 0.85,
  L4_token: 0.75,
}

type IndexedAccount = {
  id: string
  name: string
  normalized: string
  core: string
  city: string | null
  state: string | null
}

type MatchIndex = {
  byNormalized: Map<string, IndexedAccount[]>
  byCore: Map<string, IndexedAccount[]>
  byAlias: Map<string, IndexedAccount[]>
  byToken: Map<string, IndexedAccount[]>
  all: IndexedAccount[]
}

let cachedIndex: MatchIndex | null = null

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const arr = map.get(key)
  if (arr) arr.push(value)
  else map.set(key, [value])
}

/**
 * Load every account into memory once per process.
 *
 * 22k rows is a few MB and makes L3/L4 candidate generation free. Per-call
 * SQL for core and token matching would need either a generated core column or
 * a trigram index, and neither can reproduce the TypeScript normalizer exactly.
 */
export async function buildMatchIndex(supabase: SupabaseClient): Promise<MatchIndex> {
  const all: IndexedAccount[] = []
  const PAGE = 1000

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("accounts")
      .select("id,name,normalized_name,city,state")
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`build match index: ${error.message}`)
    if (!data?.length) break
    for (const r of data) {
      all.push({
        id: r.id as string,
        name: r.name as string,
        normalized: (r.normalized_name as string) ?? "",
        core: normalizeToCore((r.name as string) ?? ""),
        city: (r.city as string) ?? null,
        state: (r.state as string) ?? null,
      })
    }
    if (data.length < PAGE) break
  }

  const index: MatchIndex = {
    byNormalized: new Map(),
    byCore: new Map(),
    byAlias: new Map(),
    byToken: new Map(),
    all,
  }

  for (const a of all) {
    push(index.byNormalized, a.normalized, a)
    push(index.byCore, a.core, a)
    for (const t of new Set(tokenize(a.name))) {
      if (isDistinctiveToken(t)) push(index.byToken, t, a)
    }
  }

  const byId = new Map(all.map((a) => [a.id, a]))
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("account_aliases")
      .select("account_id,normalized_alias")
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`build alias index: ${error.message}`)
    if (!data?.length) break
    for (const r of data) {
      const acct = byId.get(r.account_id as string)
      if (acct) push(index.byAlias, r.normalized_alias as string, acct)
    }
    if (data.length < PAGE) break
  }

  cachedIndex = index
  return index
}

export function invalidateMatchIndex(): void {
  cachedIndex = null
}

async function getIndex(supabase: SupabaseClient): Promise<MatchIndex> {
  return cachedIndex ?? (await buildMatchIndex(supabase))
}

function sameCity(a: string | null, b: string | null): boolean {
  if (!a || !b) return false
  return a.trim().toUpperCase() === b.trim().toUpperCase()
}

/**
 * Narrow a candidate list to one.
 *
 * State is a hard filter — we never merge across state lines. City is the
 * tiebreak. Anything still ambiguous is returned as such so a human can decide
 * rather than the pipeline guessing.
 */
function disambiguate(
  candidates: IndexedAccount[],
  city: string | null,
  state: string,
): IndexedAccount | "ambiguous" | null {
  const inState = candidates.filter((c) => (c.state ?? "CO") === state)
  if (inState.length === 0) return null
  if (inState.length === 1) return inState[0]

  const cityMatches = inState.filter((c) => sameCity(c.city, city))
  if (cityMatches.length === 1) return cityMatches[0]
  return "ambiguous"
}

export async function findAccountMatch(
  supabase: SupabaseClient,
  name: string,
  city: string | null,
  state = "CO",
): Promise<MatchResult | AmbiguousResult | null> {
  const index = await getIndex(supabase)
  const normalized = normalizeName(name)
  const core = normalizeToCore(name)
  if (!normalized) return null

  const attempt = (
    level: MatchLevel,
    candidates: IndexedAccount[],
  ): MatchResult | AmbiguousResult | null => {
    if (!candidates.length) return null
    const picked = disambiguate(candidates, city, state)
    if (picked === null) return null
    if (picked === "ambiguous") {
      return {
        ambiguous: true,
        level,
        candidates: candidates.map((c) => ({ accountId: c.id, name: c.name, city: c.city })),
      }
    }
    return {
      accountId: picked.id,
      matchLevel: level,
      confidence: LEVEL_CONFIDENCE[level],
      matchedName: picked.name,
    }
  }

  // L1 — exact normalized name.
  const l1 = attempt("L1_exact", index.byNormalized.get(normalized) ?? [])
  if (l1) return l1

  // L2 — known alias.
  const l2 = attempt("L2_alias", index.byAlias.get(normalized) ?? [])
  if (l2) return l2

  // L3 — equal core. Allowed only when the core carries identity by itself, or
  // when the city agrees.
  const coreCandidates = index.byCore.get(core) ?? []
  if (coreCandidates.length) {
    const distinctive = coreIsDistinctive(core)
    const usable = distinctive
      ? coreCandidates
      : coreCandidates.filter((c) => sameCity(c.city, city))
    const l3 = attempt("L3_core", usable)
    if (l3) return l3
  }

  // L4 — token overlap, gated on a shared distinctive token so that two names
  // sharing only filler words never qualify.
  const seen = new Set<string>()
  const tokenCandidates: IndexedAccount[] = []
  for (const t of new Set(tokenize(name))) {
    if (!isDistinctiveToken(t)) continue
    for (const cand of index.byToken.get(t) ?? []) {
      if (seen.has(cand.id)) continue
      seen.add(cand.id)
      if (
        tokenSimilarity(name, cand.name) >= 0.7 &&
        sharedDistinctiveTokens(name, cand.name).length > 0
      ) {
        tokenCandidates.push(cand)
      }
    }
  }
  const l4 = attempt("L4_token", tokenCandidates)
  if (l4) return l4

  return null
}

export function isAmbiguous(r: MatchResult | AmbiguousResult | null): r is AmbiguousResult {
  return r !== null && "ambiguous" in r
}
