import { getServiceClient } from "../lib/supabase"

/**
 * Recompute data_completeness and priority_score for every account.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/recompute-scores.ts
 *
 * The arithmetic lives in the recompute_account_scores() SQL function, not
 * here. Scoring 22k accounts from TypeScript would be tens of thousands of
 * round trips; as a set-based statement it is two UPDATEs. This script exists
 * to invoke it, log the run, and show the resulting distribution.
 *
 * Both columns are derived — run this after any ingestion.
 */

function bar(n: number, max: number, width = 40): string {
  if (max <= 0) return ""
  return "#".repeat(Math.max(n > 0 ? 1 : 0, Math.round((n / max) * width)))
}

async function main() {
  const supabase = getServiceClient()

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "recompute-scores" } })
    .select("id")
    .single()
  const runId = run?.id as string | undefined

  const started = Date.now()
  console.log("recomputing scores...")

  const { data, error } = await supabase.rpc("recompute_account_scores")
  if (error) {
    if (runId) {
      await supabase.from("ingestion_runs").update({
        completed_at: new Date().toISOString(),
        status: "failed",
        error_message: error.message,
      }).eq("id", runId)
    }
    throw new Error(`recompute_account_scores: ${error.message}`)
  }

  const scored = Array.isArray(data) ? Number(data[0]?.accounts_scored ?? 0) : Number(data ?? 0)
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`scored ${scored} accounts in ${elapsed}s\n`)

  // ---- completeness histogram ----------------------------------------------
  const buckets: Array<{ label: string; lo: number; hi: number }> = [
    { label: "0.00-0.19", lo: 0, hi: 0.2 },
    { label: "0.20-0.39", lo: 0.2, hi: 0.4 },
    { label: "0.40-0.59", lo: 0.4, hi: 0.6 },
    { label: "0.60-0.79", lo: 0.6, hi: 0.8 },
    { label: "0.80-1.00", lo: 0.8, hi: 1.01 },
  ]
  const counts: number[] = []
  for (const b of buckets) {
    const { count } = await supabase
      .from("accounts")
      .select("id", { count: "exact", head: true })
      .gte("data_completeness", b.lo)
      .lt("data_completeness", b.hi)
    counts.push(count ?? 0)
  }
  const max = Math.max(...counts, 1)
  console.log("data_completeness distribution")
  buckets.forEach((b, i) => {
    console.log(`  ${b.label}  ${String(counts[i]).padStart(6)}  ${bar(counts[i], max)}`)
  })

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(),
      status: "success",
      records_seen: scored,
      records_updated: scored,
      metadata: {
        job: "recompute-scores",
        elapsed_seconds: Number(elapsed),
        completeness_histogram: Object.fromEntries(buckets.map((b, i) => [b.label, counts[i]])),
      },
    }).eq("id", runId)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
