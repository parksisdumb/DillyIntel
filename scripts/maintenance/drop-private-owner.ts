import { getServiceClient } from "../lib/supabase"

/**
 * Retire the private_owner keyword group's output.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/drop-private-owner.ts [--confirm]
 *
 * The group matched ~59k Good Standing entities statewide on PROPERTIES /
 * REALTY / HOLDINGS / INVESTMENTS / CAPITAL / VENTURES and produced 3,944
 * accounts that are almost entirely shell LLCs — a registered-agent address and
 * nothing behind it.
 *
 * NOTE ON THE CRITERIA. The brief said to delete accounts with "no locations,
 * no people, no properties, no signals". Taken literally that deletes nothing:
 * the SOS adapter created a location for every one of these from the same
 * registry row, so "no locations" never holds. That location is not independent
 * evidence — it is the same fact restated — so it is excluded from the test.
 * Everything else is enforced, plus permit activity and verification.
 */

async function main() {
  const confirm = process.argv.includes("--confirm")
  const supabase = getServiceClient()

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "drop-private-owner", confirm } })
    .select("id")
    .single()
  const runId = run?.id as string | undefined

  const before = await supabase.from("accounts").select("id", { count: "exact", head: true })
  console.log(`accounts before: ${before.count}`)

  // Collect ids first so the safety predicates are visible and auditable.
  const doomed: string[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("accounts")
      .select("id")
      .eq("account_type", "private_owner")
      .eq("primary_source_slug", "colorado_sos")
      .eq("is_verified", false)
      .or("permit_count.is.null,permit_count.eq.0")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan: ${error.message}`)
    if (!data?.length) break
    doomed.push(...data.map((r) => r.id as string))
    if (data.length < PAGE) break
  }

  // Exclude anything with engagement data attached.
  //
  // Queried from the child tables rather than by filtering accounts in batches:
  // an .in() list of 500 UUIDs is an 18KB query string and PostgREST rejects
  // it. These tables are far smaller than the candidate set anyway.
  const engaged = new Set<string>()
  for (const table of ["people", "account_properties", "signal_accounts"] as const) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from(table).select("account_id").range(from, from + PAGE - 1)
      if (error) throw new Error(`${table} check: ${error.message}`)
      if (!data?.length) break
      for (const r of data) if (r.account_id) engaged.add(r.account_id as string)
      if (data.length < PAGE) break
    }
  }

  const targets = doomed.filter((id) => !engaged.has(id))
  console.log(`private_owner candidates: ${doomed.length}`)
  console.log(`excluded for engagement:  ${engaged.size}`)
  console.log(`to delete:                ${targets.length}`)

  if (!confirm) {
    console.log("\nREPORT ONLY — nothing deleted. Re-run with --confirm.")
    if (runId) {
      await supabase.from("ingestion_runs").update({
        completed_at: new Date().toISOString(), status: "success",
        records_seen: doomed.length, records_skipped: targets.length,
        metadata: { job: "drop-private-owner", mode: "report", would_delete: targets.length },
      }).eq("id", runId)
    }
    return
  }

  let deleted = 0
  for (let i = 0; i < targets.length; i += 500) {
    const batch = targets.slice(i, i + 500)
    const { error } = await supabase.from("accounts").delete().in("id", batch)
    if (error) throw new Error(`delete batch @${i}: ${error.message}`)
    deleted += batch.length
    if (deleted % 1000 === 0) console.log(`  ...${deleted}/${targets.length}`)
  }

  const after = await supabase.from("accounts").select("id", { count: "exact", head: true })
  console.log(`\ndeleted ${deleted} accounts`)
  console.log(`accounts after: ${after.count}`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_seen: doomed.length, records_skipped: deleted,
      metadata: {
        job: "drop-private-owner", mode: "execute",
        deleted, accounts_before: before.count, accounts_after: after.count,
      },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
