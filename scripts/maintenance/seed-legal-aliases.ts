import { getServiceClient } from "../lib/supabase"
import { normalizeName } from "../lib/normalize"

/**
 * Seed legal-name aliases for accounts whose assessor name differs from their
 * common name.
 *
 * Denver's assessor records owner-of-record under the legal corporate name.
 * Denver Public Schools appears as "SCHOOL DISTRICT NO 1", the University of
 * Denver as "COLORADO SEMINARY". Without these aliases the single largest
 * portfolio signal in the dataset — roughly 19M sqft across accounts we already
 * seeded — resolves to nothing.
 *
 * Every entry below is a documented legal name, not a guess. Where identity is
 * genuinely shared, it is deliberately omitted: "BOARD OF DIRECTORS OF THE
 * AURARIA HIGHER EDUCATION CTR" owns 24 parcels / 2.1M sqft but is a joint
 * campus for MSU Denver, CU Denver, and CCD — assigning it to any one of them
 * would be wrong, so it stays unlinked pending a decision.
 */

const ALIASES: Array<{ account: string; alias: string; note: string }> = [
  { account: "Denver Public Schools", alias: "SCHOOL DISTRICT NO 1",
    note: "Legal name: School District No. 1 in the City and County of Denver" },
  { account: "Denver Public Schools", alias: "SCHOOL DISTRICT NO 1 IN THE CITY & COUNTY OF DENVER & STATE OF CO",
    note: "Full legal name as filed on parcels" },
  { account: "University of Denver", alias: "COLORADO SEMINARY UNIVERSITY OF DENVER",
    note: "DU's legal corporate name is Colorado Seminary" },
  { account: "University of Denver", alias: "COLORADO SEMINARY",
    note: "Short form of the legal corporate name" },
  { account: "Denver Health", alias: "DENVER HEALTH & HOSPITAL AUTHORITY",
    note: "Legal name of the authority" },
  { account: "Denver Health", alias: "DENVER HEALTH AND HOSPITAL AUTHORITY",
    note: "Spelled-out variant used on some parcels" },
  { account: "National Jewish Health", alias: "NATIONAL JEWISH CENTER FOR IMMUNOLOGY & RESPIRATORY MDCN",
    note: "Former legal name still on parcel records" },
]

async function main() {
  const supabase = getServiceClient()
  const { data: run } = await supabase
    .from("ingestion_runs")
    .insert({ status: "running", metadata: { job: "seed-legal-aliases" } })
    .select("id").single()
  const runId = run?.id as string | undefined

  let created = 0
  const missing: string[] = []

  for (const entry of ALIASES) {
    const { data: acct, error } = await supabase
      .from("accounts").select("id,name").eq("name", entry.account).limit(1)
    if (error) throw new Error(`lookup ${entry.account}: ${error.message}`)
    if (!acct?.length) { missing.push(entry.account); continue }

    const { error: insErr } = await supabase.from("account_aliases").upsert(
      {
        account_id: acct[0].id,
        alias: entry.alias,
        normalized_alias: normalizeName(entry.alias),
        alias_type: "legal_name",
        source_slug: "denver_assessor",
        confidence: 0.95,
      },
      { onConflict: "account_id,normalized_alias" },
    )
    if (insErr) throw new Error(`alias ${entry.alias}: ${insErr.message}`)
    created += 1
    console.log(`  ${entry.account}  <-  ${entry.alias}`)
  }

  console.log(`\n${created} aliases seeded`)
  if (missing.length) console.log(`accounts not found: ${[...new Set(missing)].join(", ")}`)

  if (runId) {
    await supabase.from("ingestion_runs").update({
      completed_at: new Date().toISOString(), status: "success",
      records_created: created,
      metadata: { job: "seed-legal-aliases", created, missing },
    }).eq("id", runId)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
