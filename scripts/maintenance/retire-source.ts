import { getServiceClient } from "../lib/supabase"

/**
 * Retire properties from a superseded source.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/retire-source.ts --slug=denver_assessor [--confirm]
 *
 * The Phase 4 Denver adapter wrote under `denver_assessor`; the Phase 5
 * config-driven adapter writes the same parcels under `assessor_denver` with a
 * corrected commercial filter (16,408 vs 14,623) and proper subtype tags. The
 * upsert conflict target is (primary_source_slug, source_record_id), so the two
 * slugs never collided and every Denver parcel exists twice.
 *
 * Double-counted parcels would inflate properties_managed_count — the heaviest
 * term in the score — for every Denver owner.
 *
 * Report-only without --confirm. account_properties links cascade.
 */

async function main() {
  const args = process.argv.slice(2)
  const slug = args.find((a) => a.startsWith("--slug="))?.split("=")[1]
  const confirm = args.includes("--confirm")
  if (!slug) throw new Error("--slug=<source_slug> required")

  const supabase = getServiceClient()

  const { count: total } = await supabase
    .from("properties").select("id", { count: "exact", head: true })
    .eq("primary_source_slug", slug)
  console.log(`properties under "${slug}": ${total}`)

  // How many are genuinely superseded — i.e. the same parcel exists under
  // another source? Anything unique to this slug would be real data loss.
  const ids: string[] = []
  const parcels: string[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("properties").select("id,parcel_id")
      .eq("primary_source_slug", slug)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan: ${error.message}`)
    if (!data?.length) break
    for (const r of data) { ids.push(r.id as string); if (r.parcel_id) parcels.push(String(r.parcel_id)) }
    if (data.length < PAGE) break
  }

  // Build the set of parcel_ids present under OTHER sources.
  const elsewhere = new Set<string>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("properties").select("parcel_id,primary_source_slug")
      .neq("primary_source_slug", slug)
      .order("id")
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`scan others: ${error.message}`)
    if (!data?.length) break
    for (const r of data) if (r.parcel_id) elsewhere.add(String(r.parcel_id))
    if (data.length < PAGE) break
  }

  const covered = parcels.filter((p) => elsewhere.has(p)).length
  const orphaned = parcels.length - covered
  console.log(`  parcels also present under another source: ${covered}`)
  console.log(`  parcels UNIQUE to this source (would be lost): ${orphaned}`)

  const { count: links } = await supabase
    .from("account_properties").select("id", { count: "exact", head: true })
    .in("property_id", ids.slice(0, 1))  // cheap existence probe only
  void links

  if (!confirm) {
    console.log("\nREPORT ONLY — nothing deleted. Re-run with --confirm.")
    return
  }
  // Orphans are parcels the superseding source deliberately excludes. Allowing
  // them requires stating the expected number, so a filter change that suddenly
  // orphans thousands stops the run instead of quietly discarding them.
  const maxOrphans = Number(args.find((a) => a.startsWith("--max-orphans="))?.split("=")[1] ?? 0)
  if (orphaned > maxOrphans) {
    console.log(
      `\nREFUSING: ${orphaned} parcels exist only under "${slug}" ` +
        `(--max-orphans=${maxOrphans}). Deleting would lose them.`,
    )
    process.exit(1)
  }

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "retire-source", slug } })
    .select("id").single()
  const runId = run?.id as string | undefined

  let deleted = 0
  for (let i = 0; i < ids.length; i += 500) {
    const batch = ids.slice(i, i + 500)
    const { error } = await supabase.from("properties").delete().in("id", batch)
    if (error) throw new Error(`delete @${i}: ${error.message}`)
    deleted += batch.length
    if (deleted % 5000 === 0) console.log(`  ...${deleted}/${ids.length}`)
  }
  console.log(`deleted ${deleted} properties from "${slug}"`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_seen: ids.length, records_skipped: deleted,
      metadata: { job: "retire-source", slug, deleted, superseded_parcels: covered },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
