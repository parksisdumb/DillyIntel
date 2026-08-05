import { readFileSync } from "node:fs"
import { getServiceClient } from "../lib/supabase"

/**
 * Import a filled-in research worklist.
 *
 *   npx tsx --env-file=.env.local scripts/maintenance/import-research.ts --in=research-targets.csv [--confirm]
 *
 * Human-researched numbers are authoritative: they land with is_verified = true
 * on the account and as an account_claims row carrying the researcher's note,
 * so a figure can always be traced to who asserted it.
 *
 * Report-only without --confirm.
 */

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"') inQuotes = true
    else if (c === ",") { row.push(field); field = "" }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = "" }
    else if (c !== "\r") field += c
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row) }

  const [header, ...body] = rows
  return body
    .filter((r) => r.some((v) => v.trim() !== ""))
    .map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])))
}

function numOrNull(v: string): number | null {
  if (!v) return null
  const n = Number(v.replace(/[,$\s]/g, ""))
  return Number.isFinite(n) && n > 0 ? n : null
}

async function main() {
  const args = process.argv.slice(2)
  const inPath = args.find((a) => a.startsWith("--in="))?.split("=")[1] ?? "research-targets.csv"
  const confirm = args.includes("--confirm")

  const supabase = getServiceClient()
  const rows = parseCsv(readFileSync(inPath, "utf8"))
  console.log(`${rows.length} rows in ${inPath}`)

  const updates = rows
    .map((r) => ({
      id: r.account_id,
      name: r.name,
      properties_managed_count: numOrNull(r.properties_managed_count),
      sqft_managed: numOrNull(r.sqft_managed),
      units_managed: numOrNull(r.units_managed),
      phone: r.phone || null,
      notes: r.notes || null,
    }))
    .filter((u) =>
      u.id &&
      (u.properties_managed_count || u.sqft_managed || u.units_managed || u.phone),
    )

  console.log(`${updates.length} rows carry researched values`)
  if (!updates.length) return

  if (!confirm) {
    updates.slice(0, 10).forEach((u) =>
      console.log(`  ${u.name}: props=${u.properties_managed_count ?? "-"} sqft=${u.sqft_managed ?? "-"} units=${u.units_managed ?? "-"} phone=${u.phone ?? "-"}`))
    console.log("\nREPORT ONLY — re-run with --confirm to apply.")
    return
  }

  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "import-research", file: inPath } })
    .select("id").single()
  const runId = run?.id as string | undefined

  let applied = 0
  const errors: string[] = []
  for (const u of updates) {
    const patch: Record<string, unknown> = { is_verified: true }
    if (u.properties_managed_count) patch.properties_managed_count = u.properties_managed_count
    if (u.sqft_managed) patch.sqft_managed = u.sqft_managed
    if (u.units_managed) patch.units_managed = u.units_managed
    if (u.phone) patch.phone = u.phone
    if (u.notes) patch.notes = u.notes

    const { error } = await supabase.from("accounts").update(patch).eq("id", u.id)
    if (error) { errors.push(`${u.name}: ${error.message}`); continue }

    // A claim row per researched figure, so the number keeps its provenance.
    for (const [type, value] of [
      ["properties_managed", u.properties_managed_count],
      ["sqft_managed", u.sqft_managed],
      ["units_managed", u.units_managed],
    ] as const) {
      if (!value) continue
      await supabase.from("account_claims").insert({
        account_id: u.id,
        claim_type: type,
        claim_value: value,
        claim_text: u.notes ?? "manual research",
        source_url: null,
        confidence: 0.95,
        is_verified: true,
      })
    }
    applied += 1
  }

  console.log(`applied ${applied} accounts, ${errors.length} errors`)
  errors.slice(0, 5).forEach((e) => console.log(`  - ${e}`))

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(),
      status: errors.length ? "partial" : "success",
      records_seen: rows.length, records_updated: applied,
      error_message: errors.slice(0, 10).join("; ") || null,
      metadata: { job: "import-research", applied, file: inPath },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
