import { writeFileSync } from "node:fs"
import { getServiceClient } from "../lib/supabase"

/**
 * Generate a manual-research worklist.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/research-targets.ts [--limit=100] [--out=path]
 *
 * The top accounts by priority_score that are MISSING portfolio data. Portfolio
 * size is the model's largest lever and is null on most accounts, so a couple
 * of hours of human research on this list moves the ranking more than any
 * automated source currently available.
 *
 * Pairs with import-research.ts, which reads the filled-in file back and marks
 * the researched fields verified.
 */

function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

async function main() {
  const args = process.argv.slice(2)
  const limit = Number(args.find((a) => a.startsWith("--limit="))?.split("=")[1] ?? 100)
  const out = args.find((a) => a.startsWith("--out="))?.split("=")[1] ?? "research-targets.csv"

  const supabase = getServiceClient()
  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "research-targets" } })
    .select("id").single()
  const runId = run?.id as string | undefined

  // Missing portfolio = the gap this list exists to close.
  const { data, error } = await supabase
    .from("accounts")
    .select("id,name,account_type,city,markets_present,website,properties_managed_count,sqft_managed,priority_score,phone")
    .or("properties_managed_count.is.null,properties_managed_count.eq.0")
    .order("priority_score", { ascending: false })
    .limit(limit)
  if (error) throw new Error(`query: ${error.message}`)

  const header = [
    "account_id", "name", "account_type", "market", "website",
    "current_properties_count", "current_sqft",
    "research_url_google", "research_url_linkedin",
    "properties_managed_count", "sqft_managed", "units_managed", "phone", "notes",
  ]

  const lines = [header.join(",")]
  for (const a of data ?? []) {
    const name = String(a.name ?? "")
    const city = String(a.city ?? "Denver")
    const google =
      "https://www.google.com/search?q=" +
      encodeURIComponent(`${name} ${city} commercial properties managed`)
    const linkedin =
      "https://www.linkedin.com/search/results/companies/?keywords=" + encodeURIComponent(name)
    lines.push([
      a.id, name, a.account_type,
      Array.isArray(a.markets_present) ? a.markets_present.join("|") : "",
      a.website ?? "",
      a.properties_managed_count ?? 0,
      a.sqft_managed ?? 0,
      google, linkedin,
      "", "", "", a.phone ?? "", "",   // blank columns for the researcher to fill
    ].map(csvEscape).join(","))
  }

  writeFileSync(out, lines.join("\n"), "utf8")
  console.log(`wrote ${(data?.length ?? 0)} rows to ${out}`)
  console.log("Fill properties_managed_count / sqft_managed / units_managed / phone, then:")
  console.log(`  npx tsx --env-file=.env.local scripts/maintenance/import-research.ts --in=${out}`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_seen: data?.length ?? 0,
      metadata: { job: "research-targets", rows: data?.length ?? 0, out },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
