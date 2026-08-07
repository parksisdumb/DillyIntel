import type { SupabaseClient } from "@supabase/supabase-js"
import { getServiceClient } from "../lib/supabase"
import { isDistinctiveToken, normalizeName, normalizeToCore } from "../lib/normalize"

/**
 * A core shared by more than this many accounts is a generic word, not a
 * company name. Real duplicate clusters are 2-3 rows: the seed, the registry
 * filing, and the permit-desk spelling. A core matching 20 accounts
 * ("INSURANCE", "LEGACY", "JANITORIAL") is a category everyone is in.
 */
const MAX_CLUSTER_SIZE = 3

function distinctiveTokenCount(core: string): number {
  return core.split(" ").filter((t) => t && isDistinctiveToken(t)).length
}

function uniform<T>(values: T[]): boolean {
  return values.length > 0 && values.every((v) => v === values[0])
}

/**
 * Is a cluster strong enough to merge automatically?
 *
 * Two independent routes, because the evidence comes in two shapes:
 *
 *   - Two or more distinctive tokens ("HENSEL PHELPS", "MILENDER WHITE") is a
 *     company name, and stands on its own even across cities — Hensel Phelps
 *     files permits from Denver and is headquartered in Greeley.
 *   - One weak token ("PCL", "MORTENSON") needs corroboration: every member
 *     must sit in the same city AND carry the same account_type. That is what
 *     separates "Mortenson / M A MORTENSON COMPANY" (both Denver GCs) from
 *     "Goodwin & Company / GOODWIN CONSTRUCTION" (Denver HOA manager vs
 *     Colorado Springs contractor).
 */
function clusterIsStrong(core: string, members: Account[]): { ok: boolean; why: string } {
  if (members.length > MAX_CLUSTER_SIZE) {
    return { ok: false, why: `generic core (${members.length} members)` }
  }
  if (distinctiveTokenCount(core) >= 2) {
    return { ok: true, why: "multi-token name" }
  }
  const cities = members.map((m) => (m.city ?? "").trim().toUpperCase())
  const types = members.map((m) => m.account_type ?? "")
  if (cities.some((c) => c === "")) return { ok: false, why: "weak core, missing city" }
  if (!uniform(cities)) return { ok: false, why: "weak core, cities differ" }
  if (!uniform(types)) return { ok: false, why: "weak core, account types differ" }
  return { ok: true, why: "weak core, corroborated by city + type" }
}

/**
 * Find and merge duplicate accounts.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/dedupe-accounts.ts [--confirm] [--limit=N]
 *
 * Report-only unless --confirm is passed. Nothing is destructive without it.
 *
 * Safety rails, in order of importance:
 *   - never merge across states
 *   - never delete a verified account; a cluster with two verified accounts is
 *     skipped for human review rather than resolved by guesswork
 *   - a non-distinctive core ("SUMMIT", "COLORADO") only clusters within a
 *     single city, because core normalization is lossy and would otherwise
 *     merge unrelated companies sharing one common word
 */

type Account = {
  id: string
  name: string
  normalized_name: string
  city: string | null
  state: string | null
  account_type: string | null
  is_verified: boolean
  confidence: number | null
  permit_count: number | null
  permit_valuation_total: number | null
  last_permit_date: string | null
  segments: string[] | null
  tags: string[] | null
  markets_present: string[] | null
  location_count: number | null
  primary_source_slug: string | null
  contributing_sources: string[] | null
}

type Cluster = {
  core: string
  state: string
  survivor: Account
  losers: Account[]
  reason: string
}

async function loadAccounts(supabase: SupabaseClient): Promise<Account[]> {
  const out: Account[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("accounts")
      .select(
        "id,name,normalized_name,city,state,account_type,is_verified,confidence," +
          "permit_count,permit_valuation_total,last_permit_date,segments,tags," +
          "markets_present,location_count,primary_source_slug,contributing_sources",
      )
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`load accounts: ${error.message}`)
    if (!data?.length) break
    out.push(...(data as unknown as Account[]))
    if (data.length < PAGE) break
  }
  return out
}

/** Verified wins; then more locations; then higher confidence; then older id for stability. */
function pickSurvivor(members: Account[]): { survivor: Account; reason: string } {
  const verified = members.filter((m) => m.is_verified)
  if (verified.length === 1) return { survivor: verified[0], reason: "verified" }

  const pool = verified.length > 1 ? verified : members
  const sorted = [...pool].sort((a, b) => {
    const la = a.location_count ?? 0
    const lb = b.location_count ?? 0
    if (lb !== la) return lb - la
    const ca = Number(a.confidence ?? 0)
    const cb = Number(b.confidence ?? 0)
    if (cb !== ca) return cb - ca
    return a.id.localeCompare(b.id)
  })
  return {
    survivor: sorted[0],
    reason: verified.length > 1 ? "multiple verified" : "most locations / confidence",
  }
}

function buildClusters(accounts: Account[]): { clusters: Cluster[]; skipped: Cluster[]; rejected: Map<string, number> } {
  const groups = new Map<string, Account[]>()
  for (const a of accounts) {
    const state = a.state ?? "CO"
    const core = normalizeToCore(a.name)
    if (!core) continue
    const key = `${state}||${core}`
    const arr = groups.get(key)
    if (arr) arr.push(a)
    else groups.set(key, [a])
  }

  const clusters: Cluster[] = []
  const skipped: Cluster[] = []
  const rejected = new Map<string, number>()

  for (const [key, members] of groups) {
    if (members.length < 2) continue
    const [state, core] = key.split("||")

    const strong = clusterIsStrong(core, members)
    if (!strong.ok) {
      rejected.set(strong.why.replace(/\(\d+ members\)/, "(>3 members)"),
        (rejected.get(strong.why.replace(/\(\d+ members\)/, "(>3 members)")) ?? 0) + 1)
      continue
    }

    const { survivor, reason } = pickSurvivor(members)
    const losers = members.filter((m) => m.id !== survivor.id)
    const cluster: Cluster = { core, state, survivor, losers, reason: `${reason}; ${strong.why}` }

    // Never delete a verified account. Two verified rows in one cluster is a
    // genuine question about which is canonical — a human decides.
    if (losers.some((l) => l.is_verified)) skipped.push(cluster)
    else clusters.push(cluster)
  }

  return { clusters, skipped, rejected }
}

function fmtMoney(v: number | null): string {
  if (!v) return "-"
  return "$" + Math.round(v).toLocaleString("en-US")
}

async function mergeCluster(supabase: SupabaseClient, c: Cluster): Promise<void> {
  const survivorId = c.survivor.id

  for (const loser of c.losers) {
    // 1. Record the loser's name so future ingests resolve to the survivor.
    await supabase.from("account_aliases").upsert(
      {
        account_id: survivorId,
        alias: loser.name,
        normalized_alias: normalizeName(loser.name),
        alias_type: "merged_duplicate",
        source_slug: loser.primary_source_slug,
        confidence: 0.9,
      },
      { onConflict: "account_id,normalized_alias" },
    )

    // 2. Locations — drop the loser's row where the survivor already has that
    //    address, otherwise reparent it.
    const { data: survivorLocs } = await supabase
      .from("account_locations").select("address").eq("account_id", survivorId)
    const have = new Set(
      (survivorLocs ?? []).map((l) => String(l.address ?? "").toUpperCase().replace(/\s+/g, " ").trim()),
    )
    const { data: loserLocs } = await supabase
      .from("account_locations").select("id,address").eq("account_id", loser.id)
    for (const l of loserLocs ?? []) {
      const key = String(l.address ?? "").toUpperCase().replace(/\s+/g, " ").trim()
      if (key && have.has(key)) {
        await supabase.from("account_locations").delete().eq("id", l.id)
      } else {
        await supabase.from("account_locations").update({ account_id: survivorId }).eq("id", l.id)
        if (key) have.add(key)
      }
    }

    // 3. People, links — reparent, dropping rows that would violate the
    //    survivor's unique constraints.
    await supabase.from("people").update({ account_id: survivorId }).eq("account_id", loser.id)

    const { data: survivorProps } = await supabase
      .from("account_properties").select("property_id,relationship").eq("account_id", survivorId)
    const propKeys = new Set((survivorProps ?? []).map((p) => `${p.property_id}|${p.relationship}`))
    const { data: loserProps } = await supabase
      .from("account_properties").select("id,property_id,relationship").eq("account_id", loser.id)
    for (const p of loserProps ?? []) {
      if (propKeys.has(`${p.property_id}|${p.relationship}`)) {
        await supabase.from("account_properties").delete().eq("id", p.id)
      } else {
        await supabase.from("account_properties").update({ account_id: survivorId }).eq("id", p.id)
      }
    }

    const { data: survivorSignals } = await supabase
      .from("signal_accounts").select("signal_id").eq("account_id", survivorId)
    const sigKeys = new Set((survivorSignals ?? []).map((s) => String(s.signal_id)))
    const { data: loserSignals } = await supabase
      .from("signal_accounts").select("id,signal_id").eq("account_id", loser.id)
    for (const s of loserSignals ?? []) {
      if (sigKeys.has(String(s.signal_id))) {
        await supabase.from("signal_accounts").delete().eq("id", s.id)
      } else {
        await supabase.from("signal_accounts").update({ account_id: survivorId }).eq("id", s.id)
        sigKeys.add(String(s.signal_id))
      }
    }

    // 4. Move the loser's aliases across too.
    await supabase.from("account_aliases").update({ account_id: survivorId }).eq("account_id", loser.id)
  }

  // 5. Roll the losers' facts into the survivor.
  const all = [c.survivor, ...c.losers]
  const permitCount = all.reduce((s, a) => s + (a.permit_count ?? 0), 0)
  const permitValue = all.reduce((s, a) => s + Number(a.permit_valuation_total ?? 0), 0)
  const lastPermit = all
    .map((a) => a.last_permit_date)
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1) ?? null
  const union = (key: "segments" | "tags" | "markets_present") =>
    [...new Set(all.flatMap((a) => a[key] ?? []))]
  const sources = [
    ...new Set(
      all.flatMap((a) => [...(a.contributing_sources ?? []), a.primary_source_slug].filter(Boolean) as string[]),
    ),
  ]

  await supabase
    .from("accounts")
    .update({
      permit_count: permitCount,
      permit_valuation_total: permitValue,
      last_permit_date: lastPermit,
      segments: union("segments"),
      tags: union("tags"),
      contributing_sources: sources,
      // markets_present is trigger-maintained from account_locations and will
      // refresh when the reparented locations land, so it is not set here.
    })
    .eq("id", survivorId)

  // 6. Delete the losers. Cascades clean up anything left behind.
  for (const loser of c.losers) {
    await supabase.from("accounts").delete().eq("id", loser.id)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const confirm = args.includes("--confirm")
  const limitArg = args.find((a) => a.startsWith("--limit="))
  const limit = limitArg ? Number(limitArg.split("=")[1]) : undefined

  const supabase = getServiceClient()

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({
      source_slug: null,
      status: "running",
      metadata: { job: "dedupe-accounts", confirm },
    })
    .select("id")
    .single()
  const runId = run?.id as string | undefined

  console.log("loading accounts...")
  const accounts = await loadAccounts(supabase)
  console.log(`${accounts.length} accounts loaded\n`)

  const { clusters, skipped, rejected } = buildClusters(accounts)

  // --only-verified restricts to clusters whose survivor is a hand-checked
  // account. Those are the highest-confidence merges in the set: a human has
  // already confirmed the survivor is a real company, so the question is only
  // whether the loser is the same company under another spelling. The
  // unverified clusters are plausible but include place-name collisions
  // ("Copper Ridge", "Castle Pines") that no automated rule separates well.
  const onlyVerified = args.includes("--only-verified")
  const pool = onlyVerified ? clusters.filter((c) => c.survivor.is_verified) : clusters
  const selected = limit ? pool.slice(0, limit) : pool
  const totalLosers = selected.reduce((s, c) => s + c.losers.length, 0)

  console.log("=".repeat(100))
  console.log(`PROPOSED MERGES: ${selected.length} clusters, ${totalLosers} accounts to be removed`)
  console.log("=".repeat(100))

  for (const c of selected) {
    console.log(
      `\ncore "${c.core}" [${c.state}]  survivor: ${c.survivor.name}` +
        `  (${c.survivor.city ?? "-"}, locs=${c.survivor.location_count ?? 0}, ` +
        `verified=${c.survivor.is_verified}, permits=${c.survivor.permit_count ?? 0}, ` +
        `${fmtMoney(c.survivor.permit_valuation_total)})  [${c.reason}]`,
    )
    for (const l of c.losers) {
      console.log(
        `    <- ${l.name}  (${l.city ?? "-"}, locs=${l.location_count ?? 0}, ` +
          `verified=${l.is_verified}, permits=${l.permit_count ?? 0}, ` +
          `${fmtMoney(l.permit_valuation_total)}, src=${l.primary_source_slug})`,
      )
    }
  }

  if (rejected.size) {
    console.log("\n" + "=".repeat(100))
    console.log("REJECTED core groups — matched on core but not strong enough to merge:")
    for (const [why, n] of [...rejected.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(n).padStart(5)}  ${why}`)
    }
  }

  if (skipped.length) {
    console.log("\n" + "=".repeat(100))
    console.log(`SKIPPED — would require deleting a verified account (${skipped.length}):`)
    for (const c of skipped) {
      console.log(`  core "${c.core}": ${[c.survivor, ...c.losers].map((a) => a.name).join("  |  ")}`)
    }
  }

  const stats = {
    accounts_scanned: accounts.length,
    clusters_proposed: selected.length,
    accounts_to_remove: totalLosers,
    clusters_skipped_verified_conflict: skipped.length,
  }

  if (!confirm) {
    console.log("\n" + "=".repeat(100))
    console.log("REPORT ONLY — nothing was changed.")
    console.log("Re-run with --confirm to execute these merges.")
    console.log("=".repeat(100))
    if (runId) {
      await supabase.from("ingestion_runs").update({
        completed_at: new Date().toISOString(),
        status: "success",
        records_seen: accounts.length,
        records_skipped: totalLosers,
        metadata: { job: "dedupe-accounts", mode: "report", ...stats },
      }).eq("id", runId)
    }
    return
  }

  console.log("\nexecuting merges...")
  let merged = 0
  const errors: string[] = []
  for (const c of selected) {
    try {
      await mergeCluster(supabase, c)
      merged += c.losers.length
      if (merged % 25 === 0) console.log(`  ...${merged}/${totalLosers} removed`)
    } catch (e) {
      errors.push(`${c.core}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  console.log(`\nmerged: ${merged} accounts removed, ${errors.length} errors`)
  errors.slice(0, 10).forEach((e) => console.log(`  - ${e}`))

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(),
      status: errors.length ? "partial" : "success",
      records_seen: accounts.length,
      records_updated: selected.length,
      records_skipped: skipped.length,
      error_message: errors.slice(0, 20).join("; ") || null,
      metadata: { job: "dedupe-accounts", mode: "execute", merged, ...stats },
    }).eq("id", runId)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
