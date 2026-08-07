import { getServiceClient } from "../lib/supabase"
import { isGovernmentOwner } from "../lib/government"

/**
 * Re-apply the government owner test to existing accounts.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/retype-government.ts [--confirm]
 *
 * The blocklist was tightened after "LOVELAND CITY OF" (64 parcels) reached
 * rank 16 of the entire dataset as an institutional_owner: the rule anchored
 * "CITY OF" to the start of the name, and several assessors invert it.
 *
 * Verified accounts are never re-typed — a human decided those.
 */

async function main() {
  const confirm = process.argv.includes("--confirm")
  const supabase = getServiceClient()

  const targets: Array<{ id: string; name: string; type: string; props: number }> = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    // Only accounts derived from ownership records.
    //
    // The government patterns are calibrated for assessor OWNER names, where
    // "METRO" means a metropolitan district and "WATER" means a water district.
    // Applied to company names generally they over-match badly: "Metro Home
    // Builders LLC", "McGrane Water Engineering LLC", and "North Metro
    // Insurance" are ordinary businesses that came from the state registry, not
    // from a parcel. Requiring at least one owned parcel confines the test to
    // the population it was measured against.
    const { data, error } = await supabase
      .from("accounts")
      .select("id,name,account_type,properties_managed_count,is_verified")
      .neq("account_type", "government")
      .eq("is_verified", false)
      .gt("properties_managed_count", 0)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan: ${error.message}`)
    if (!data?.length) break
    for (const a of data) {
      if (isGovernmentOwner(String(a.name))) {
        targets.push({
          id: a.id as string, name: String(a.name),
          type: String(a.account_type), props: Number(a.properties_managed_count ?? 0),
        })
      }
    }
    if (data.length < PAGE) break
  }

  targets.sort((a, b) => b.props - a.props)
  console.log(`${targets.length} accounts now match the government test`)
  targets.slice(0, 20).forEach((t) =>
    console.log(`  ${String(t.props).padStart(4)} parcels  ${t.name.slice(0, 48).padEnd(48)} (${t.type})`))

  // Reverse direction: accounts typed 'government' that the narrowed patterns
  // no longer block. Kohl's, Macy's, the YMCA, U S Retail Partners and private
  // schools were all caught by bare-word patterns since narrowed, and must come
  // back rather than stay mistyped.
  const restore: Array<{ id: string; name: string; props: number }> = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("accounts")
      .select("id,name,properties_managed_count")
      .eq("account_type", "government")
      .eq("is_verified", false)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`restore scan: ${error.message}`)
    if (!data?.length) break
    for (const a of data) {
      if (!isGovernmentOwner(String(a.name))) {
        restore.push({ id: a.id as string, name: String(a.name), props: Number(a.properties_managed_count ?? 0) })
      }
    }
    if (data.length < PAGE) break
  }
  restore.sort((a, b) => b.props - a.props)
  console.log(`\n${restore.length} accounts no longer match and would be restored from 'government'`)
  restore.slice(0, 15).forEach((t) =>
    console.log(`  ${String(t.props).padStart(4)} parcels  ${t.name.slice(0, 52)}`))

  if (!confirm) { console.log("\nREPORT ONLY — re-run with --confirm."); return }

  for (let i = 0; i < restore.length; i += 200) {
    const batch = restore.slice(i, i + 200)
    for (const t of batch) {
      const type = t.props >= 15 ? "institutional_owner" : t.props >= 1 ? "private_owner" : "private_owner"
      await supabase.from("accounts").update({ account_type: type }).eq("id", t.id)
    }
  }
  if (restore.length) console.log(`restored ${restore.length} accounts out of 'government'`)

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "retype-government" } })
    .select("id").single()
  const runId = run?.id as string | undefined

  let updated = 0
  for (let i = 0; i < targets.length; i += 200) {
    const batch = targets.slice(i, i + 200).map((t) => t.id)
    const { error } = await supabase.from("accounts").update({ account_type: "government" }).in("id", batch)
    if (error) throw new Error(`update @${i}: ${error.message}`)
    updated += batch.length
  }
  console.log(`\nre-typed ${updated} accounts to 'government'`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_seen: targets.length, records_updated: updated,
      metadata: { job: "retype-government", updated, top: targets.slice(0, 20).map((t) => `${t.name} (${t.props})`) },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
