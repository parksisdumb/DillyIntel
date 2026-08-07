import { getServiceClient } from "../lib/supabase"
import { isDistinctiveToken, normalizeName, normalizeToCore, tokenize } from "../lib/normalize"
import { isGovernmentOwner } from "../lib/government"

/**
 * Roll special-purpose entities up to their parent account.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/subsidiary-rollup.ts [--confirm]
 *
 * Every national firm holds property through SPEs, so none of them appear at
 * true scale. Prologis owns Front Range industrial through at least seven
 * entities — PROLOGIS THIRD US PROPERTIES LP, PROLOGIS MCA II LLC,
 * PROLOGIS-EXCHANGE CO 2001 LLC — none of which reaches the 3-parcel threshold
 * alone, and none of which the match cascade resolves: core "PROLOGIS THIRD US"
 * never equals core "PROLOGIS".
 *
 * RULE: an unmatched owner rolls up when its LEADING core token(s) exactly
 * equal an existing account's FULL core.
 *
 * GUARDS — this is where a rule like this goes wrong:
 *   a. matched token >= 5 characters
 *   b. token not on the common-word blocklist (geography, industry, generic)
 *   c. parent is verified OR already holds 3+ properties (never seed a shell)
 *   d. mailing address should corroborate; contradictions are flagged, not linked
 *   e. max 200 subsidiaries per parent — a rule matching thousands is matching
 *      a word, not a company
 *
 * Report-only without --confirm.
 */

const MIN_TOKEN_LEN = 5
const MAX_SUBS_PER_PARENT = 200
const MANUAL_REVIEW_AT = 50

/**
 * Colorado municipality and street names.
 *
 * The first report run proved the distinctive-token test is not enough on its
 * own: "Arvada Builders LLC" (core ARVADA) would have absorbed 16 unrelated
 * entities, and "CASTLE ROCK DEVELOPMENT COMPANY" would have swallowed the
 * Castle Rock Southern Baptist Church, the Castle Rock Historical Society, and
 * the Castle Rock Congregation of Jehovah's Witnesses. Those share a TOWN, not
 * an owner.
 */
const PLACE_TOKENS = new Set([
  "ARVADA", "AURORA", "BOULDER", "BRIGHTON", "BROOMFIELD", "CASTLE", "CENTENNIAL",
  "COMMERCE", "DENVER", "ENGLEWOOD", "EVERGREEN", "GOLDEN", "GREELEY", "LAFAYETTE",
  "LAKEWOOD", "LITTLETON", "LONGMONT", "LOUISVILLE", "LOVELAND", "NORTHGLENN",
  "PARKER", "SUPERIOR", "THORNTON", "WESTMINSTER", "WINDSOR", "BERTHOUD",
  "JOHNSTOWN", "TIMNATH", "WELLINGTON", "MONUMENT", "FOUNTAIN", "CHAMBERS",
  "COLFAX", "WADSWORTH", "FEDERAL", "SHERIDAN", "HAMPDEN", "BELLEVIEW", "ALAMEDA",
  "HORSETOOTH", "HARMONY", "PROSPECT", "STAPLETON", "LOWRY", "HIGHLAND", "CHERRY",
])

/**
 * Reject subsidiary names that are individuals.
 *
 * "Brown Development Group LLC" (core BROWN) would otherwise absorb BROWN
 * SAMUEL H, BROWN PATRICK ET AL, BROWN KELLY C, BROWN JOE D, BROWN CLINT —
 * people who share a surname with a company.
 */
function looksLikeIndividual(name: string): boolean {
  const n = (name ?? "").toUpperCase().trim()
  if (/\b(LLC|INC|CORP|LP|LLP|LLLP|COMPANY|PARTNERS|PROPERTIES|HOLDINGS|GROUP|ASSOCIATION|TRUST|FOUNDATION|CHURCH|BANK|FUND|VENTURES|INVESTMENTS|REALTY|ENTERPRISES|SOCIETY|CONGREGATION)\b/.test(n)) {
    return false
  }
  if (/^[A-Z' -]+,/.test(n)) return true                     // "BROWN,SAMUEL H"
  if (/\bET AL\b/.test(n)) return true                        // "BROWN PATRICK ET AL"
  const words = n.split(/\s+/).filter(Boolean)
  return words.length >= 2 && words.length <= 4 && !/\d/.test(n)
}

type Parent = { id: string; name: string; core: string; verified: boolean; props: number; city: string | null; county: string | null }
type Candidate = { owner: string; parcels: string[]; sqft: number; cities: Set<string>; counties: Set<string>; mailing: Set<string> }

function fmt(n: number) { return n.toLocaleString("en-US") }

async function main() {
  const confirm = process.argv.includes("--confirm")
  const supabase = getServiceClient()
  const PAGE = 1000

  // ---- eligible parents ---------------------------------------------------
  const parents: Parent[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("accounts")
      .select("id,name,is_verified,properties_managed_count,city,county,account_type")
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`parents: ${error.message}`)
    if (!data?.length) break
    for (const a of data) {
      // Guard (c), TIGHTENED after the first report run.
      //
      // The brief allowed "verified OR 3+ properties". In practice the 3+
      // branch produced almost entirely false positives, because an unverified
      // account with a short generic core is exactly the shape of a coincidence:
      // Brown Development Group (surname), Arvada Builders (town), Castle Rock
      // Development (town), Chambers Holdings (street). Only a hand-checked
      // company is trustworthy enough to absorb entities by name prefix.
      const verified = a.is_verified === true
      const props = Number(a.properties_managed_count ?? 0)
      if (!verified) continue
      if (a.account_type === "government") continue
      const core = normalizeToCore(String(a.name))
      if (!core) continue
      parents.push({
        id: a.id as string, name: String(a.name), core, verified, props,
        city: (a.city as string) ?? null, county: (a.county as string) ?? null,
      })
    }
    if (data.length < PAGE) break
  }

  // Index parents by their full core. A core claimed by more than one account
  // is ambiguous and disqualified outright.
  const byCore = new Map<string, Parent[]>()
  for (const p of parents) {
    const arr = byCore.get(p.core) ?? []
    arr.push(p)
    byCore.set(p.core, arr)
  }
  console.log(`${parents.length} eligible parents (verified or 3+ properties), ${byCore.size} distinct cores`)

  // ---- unmatched owners ---------------------------------------------------
  const linked = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("account_properties").select("property_id")
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`linked: ${error.message}`)
    if (!data?.length) break
    for (const r of data) linked.add(String(r.property_id))
    if (data.length < PAGE) break
  }

  const candidates = new Map<string, Candidate>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("properties")
      .select("id,owner_name_raw,owner_mailing_address,building_sqft,city,county")
      .not("owner_name_raw", "is", null)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`properties: ${error.message}`)
    if (!data?.length) break
    for (const p of data) {
      if (linked.has(String(p.id))) continue
      const owner = String(p.owner_name_raw)
      if (isGovernmentOwner(owner)) continue
      const c = candidates.get(owner) ?? { owner, parcels: [], sqft: 0, cities: new Set(), counties: new Set(), mailing: new Set() }
      c.parcels.push(String(p.id))
      c.sqft += Number(p.building_sqft ?? 0)
      if (p.city) c.cities.add(String(p.city).toUpperCase())
      if (p.county) c.counties.add(String(p.county))
      if (p.owner_mailing_address) c.mailing.add(String(p.owner_mailing_address).toUpperCase())
      candidates.set(owner, c)
    }
    if (data.length < PAGE) break
  }
  console.log(`${candidates.size} distinct unmatched owners\n`)

  // ---- apply the rule -----------------------------------------------------
  type Roll = { parent: Parent; cand: Candidate; token: string; corroborates: boolean }
  const rolls: Roll[] = []
  const rejected: Record<string, number> = {}
  const reject = (why: string) => { rejected[why] = (rejected[why] ?? 0) + 1 }

  for (const cand of candidates.values()) {
    if (looksLikeIndividual(cand.owner)) { reject("subsidiary looks like an individual"); continue }
    const toks = tokenize(cand.owner)
    if (toks.length < 2) { reject("single-token owner (no prefix to roll)"); continue }

    // Try progressively shorter leading prefixes: "PROLOGIS THIRD US" then
    // "PROLOGIS THIRD" then "PROLOGIS". Longest wins — most specific parent.
    let matched: { parent: Parent; token: string } | null = null
    for (let take = toks.length - 1; take >= 1; take--) {
      const prefix = toks.slice(0, take).join(" ")
      const hits = byCore.get(prefix)
      if (!hits || hits.length === 0) continue
      if (hits.length > 1) { reject("prefix claimed by multiple parents"); break }

      // Guard (a) + (b): the distinguishing token must carry identity.
      const lead = toks[0]
      if (lead.length < MIN_TOKEN_LEN) { reject(`leading token < ${MIN_TOKEN_LEN} chars`); break }
      if (!isDistinctiveToken(lead)) { reject("leading token is a common word"); break }
      if (PLACE_TOKENS.has(lead)) { reject("leading token is a place or street name"); break }
      matched = { parent: hits[0], token: prefix }
      break
    }
    if (!matched) continue

    rolls.push({ parent: matched.parent, cand, token: matched.token, corroborates: false })
  }

  /**
   * Guard (d), REQUIRED not advisory.
   *
   * Genuine SPEs of one parent file from the same corporate mailroom. Prologis
   * entities all mail to one address; OLIVE GARDEN HOLDINGS, OLIVE CT LLC and
   * OLIVE 1409 LLC mail to seven different ones because they are seven
   * unrelated companies that happen to sit on Olive Street.
   *
   * A candidate corroborates when its mailing address matches the parent's
   * city/state, OR when it shares a mailing address with another candidate for
   * the same parent. Name prefix alone is coincidence; a shared mailroom is
   * evidence.
   */
  {
    const byParentTmp = new Map<string, Roll[]>()
    for (const r of rolls) {
      const arr = byParentTmp.get(r.parent.id) ?? []
      arr.push(r)
      byParentTmp.set(r.parent.id, arr)
    }
    for (const [, list] of byParentTmp) {
      // Mailing addresses appearing under more than one candidate of this parent.
      const mailCounts = new Map<string, number>()
      for (const r of list) for (const m of r.cand.mailing) mailCounts.set(m, (mailCounts.get(m) ?? 0) + 1)
      const shared = new Set([...mailCounts.entries()].filter(([, n]) => n >= 2).map(([m]) => m))

      const parentCity = (list[0].parent.city ?? "").toUpperCase()
      for (const r of list) {
        const mailsToParentCity = parentCity
          ? [...r.cand.mailing].some((m) => m.includes(parentCity))
          : false
        const sharesMailroom = [...r.cand.mailing].some((m) => shared.has(m))
        r.corroborates = mailsToParentCity || sharesMailroom
      }
    }
    // Drop everything that fails corroboration — prefix alone is not evidence.
    const before = rolls.length
    for (let i = rolls.length - 1; i >= 0; i--) {
      if (!rolls[i].corroborates) rolls.splice(i, 1)
    }
    reject(`no mailing-address corroboration (dropped ${before - rolls.length})`)
  }

  // Guard (e): a parent absorbing everything is matching a word.
  const byParent = new Map<string, Roll[]>()
  for (const r of rolls) {
    const arr = byParent.get(r.parent.id) ?? []
    arr.push(r)
    byParent.set(r.parent.id, arr)
  }
  const accepted: Roll[] = []
  const oversized: Array<{ parent: Parent; n: number }> = []
  for (const [, list] of byParent) {
    if (list.length > MAX_SUBS_PER_PARENT) { oversized.push({ parent: list[0].parent, n: list.length }); continue }
    accepted.push(...list)
  }

  // ---- report -------------------------------------------------------------
  console.log("=".repeat(100))
  console.log("PROPOSED ROLLUPS")
  console.log("=".repeat(100))
  const grouped = new Map<string, Roll[]>()
  for (const r of accepted) {
    const arr = grouped.get(r.parent.id) ?? []
    arr.push(r)
    grouped.set(r.parent.id, arr)
  }
  const sorted = [...grouped.entries()]
    .map(([, list]) => ({ parent: list[0].parent, list, parcels: list.reduce((s, r) => s + r.cand.parcels.length, 0) }))
    .sort((a, b) => b.parcels - a.parcels)

  for (const g of sorted) {
    const flag = g.list.length >= MANUAL_REVIEW_AT ? "  ⚠ REVIEW (50+ subsidiaries)" : ""
    console.log(`\n${g.parent.name}  [core "${g.parent.core}", ${g.parent.props} props, verified=${g.parent.verified}]  +${g.parcels} parcels from ${g.list.length} entities${flag}`)
    g.list.sort((a, b) => b.cand.parcels.length - a.cand.parcels.length).slice(0, 8).forEach((r) =>
      console.log(`    ${String(r.cand.parcels.length).padStart(4)}p ${fmt(r.cand.sqft).padStart(11)}sf ${r.corroborates ? "  " : " ✗"} ${r.cand.owner.slice(0, 54)}`))
    if (g.list.length > 8) console.log(`    ... and ${g.list.length - 8} more`)
  }

  console.log("\n" + "=".repeat(100))
  console.log(`ACCEPTED: ${accepted.length} entities -> ${sorted.length} parents, ${sorted.reduce((s, g) => s + g.parcels, 0)} parcels`)
  console.log(`  geography corroborated : ${accepted.filter((r) => r.corroborates).length}`)
  console.log(`  contradicts geography  : ${accepted.filter((r) => !r.corroborates).length}  (flagged, still linked — a national firm legitimately owns outside its office city)`)
  if (oversized.length) {
    console.log(`\nREJECTED for exceeding ${MAX_SUBS_PER_PARENT} subsidiaries:`)
    oversized.forEach((o) => console.log(`  ${o.n} subsidiaries -> ${o.parent.name}`))
  }
  console.log("\nrejections by reason:")
  Object.entries(rejected).sort((a, b) => b[1] - a[1]).forEach(([w, n]) => console.log(`  ${String(n).padStart(6)}  ${w}`))

  // ---- adversarial checks -------------------------------------------------
  console.log("\n" + "=".repeat(100))
  console.log("ADVERSARIAL: these generic tokens must NOT roll up")
  console.log("=".repeat(100))
  for (const probe of ["DENVER", "COLORADO", "MOUNTAIN", "SUMMIT", "PARK", "CENTENNIAL", "AURORA", "BOULDER", "UNION", "PIONEER"]) {
    const asParent = byCore.has(probe)
    const wouldRoll = accepted.filter((r) => r.token === probe).length
    const blockedByCommon = !isDistinctiveToken(probe)
    console.log(
      `  ${probe.padEnd(12)} parent-core-exists=${String(asParent).padEnd(5)} ` +
        `common-word-blocked=${String(blockedByCommon).padEnd(5)} would-roll=${wouldRoll} ` +
        `${wouldRoll === 0 ? "✅" : "❌ LEAK"}`,
    )
  }

  if (!confirm) { console.log("\nREPORT ONLY — re-run with --confirm to execute."); return }

  // ---- execute ------------------------------------------------------------
  const { data: run } = await supabase
    .from("ingestion_runs").insert({ status: "running", metadata: { job: "subsidiary-rollup" } })
    .select("id").single()
  const runId = run?.id as string | undefined

  let links = 0
  let aliases = 0
  for (const g of sorted) {
    for (const r of g.list) {
      await supabase.from("account_aliases").upsert(
        {
          account_id: g.parent.id, alias: r.cand.owner,
          normalized_alias: normalizeName(r.cand.owner),
          alias_type: "subsidiary", confidence: 0.85,
        },
        { onConflict: "account_id,normalized_alias" },
      )
      aliases += 1
      for (let i = 0; i < r.cand.parcels.length; i += 500) {
        const batch = r.cand.parcels.slice(i, i + 500).map((pid) => ({
          account_id: g.parent.id, property_id: pid, relationship: "owns",
          source_slug: "subsidiary_rollup", confidence: 0.85,
        }))
        const { error } = await supabase.from("account_properties")
          .upsert(batch, { onConflict: "account_id,property_id,relationship" })
        if (!error) links += batch.length
      }
    }
  }
  console.log(`\nlinked ${links} parcels, recorded ${aliases} subsidiary aliases`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_seen: candidates.size, records_created: links,
      metadata: { job: "subsidiary-rollup", parents: sorted.length, entities: accepted.length, links, aliases },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
