import { getServiceClient } from "./lib/supabase"
import { marketResolutionMetadata, resetMarketResolutionStats } from "./lib/market"
import type { AdapterResult, SourceAdapter } from "./lib/adapter"
import { manualSeedAdapter } from "./adapters/manual-seed"
import { coloradoSosAdapter } from "./adapters/colorado-sos"
import { arcgisPermitsAdapter } from "./adapters/arcgis-permits"
import { denverAssessorAdapter } from "./adapters/denver-assessor"
import { countyAssessorAdapter } from "./adapters/county-assessor"
import { websiteEnrichmentAdapter } from "./adapters/website-enrichment"

/**
 * Ingestion CLI.
 *
 *   npx tsx --env-file=.env.local scripts/run-ingest.ts \
 *     --adapter=<slug> --market=<slug> [--limit=N] [--dry-run]
 *
 * Every invocation writes an ingestion_runs row, including failures — a run
 * that dies mid-way must leave a record saying so, or the next operator cannot
 * tell "never ran" from "crashed".
 */

const ADAPTERS: SourceAdapter[] = [
  manualSeedAdapter,
  coloradoSosAdapter,
  arcgisPermitsAdapter,
  denverAssessorAdapter,
  countyAssessorAdapter,
  websiteEnrichmentAdapter,
]

function parseArgs(argv: string[]) {
  const out: Record<string, string | boolean> = {}
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue
    const [k, v] = arg.slice(2).split("=")
    out[k] = v === undefined ? true : v
  }
  return out
}

function usage(): never {
  console.error(
    "Usage: npx tsx --env-file=.env.local scripts/run-ingest.ts " +
      "--adapter=<slug> --market=<slug> [--limit=N] [--dry-run]\n\n" +
      `Adapters: ${ADAPTERS.map((a) => a.slug).join(", ")}`,
  )
  process.exit(1)
}

/**
 * Ensure the sources row exists and matches the adapter's own metadata.
 *
 * Derived from the adapter rather than maintained separately, so the registry
 * cannot drift from the code that actually runs.
 */
async function ensureSource(
  supabase: ReturnType<typeof getServiceClient>,
  adapter: SourceAdapter,
) {
  const { error } = await supabase.from("sources").upsert(
    {
      slug: adapter.slug,
      name: adapter.name,
      source_type: adapter.sourceType,
      adapter_key: adapter.slug,
      coverage_markets: adapter.supportedMarkets,
      is_enabled: true,
    },
    { onConflict: "slug" },
  )
  if (error) throw new Error(`register source: ${error.message}`)
}

function pad(s: string, n: number) {
  return s.length >= n ? s : s + " ".repeat(n - s.length)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const adapterSlug = typeof args.adapter === "string" ? args.adapter : ""
  const marketSlug = typeof args.market === "string" ? args.market : ""
  if (!adapterSlug || !marketSlug) usage()

  const adapter = ADAPTERS.find((a) => a.slug === adapterSlug)
  if (!adapter) {
    console.error(`Unknown adapter "${adapterSlug}". Known: ${ADAPTERS.map((a) => a.slug).join(", ")}`)
    process.exit(1)
  }
  if (!adapter.supportedMarkets.includes(marketSlug)) {
    console.error(
      `Adapter "${adapter.slug}" does not support market "${marketSlug}". ` +
        `Supported: ${adapter.supportedMarkets.join(", ")}`,
    )
    process.exit(1)
  }

  const limit = typeof args.limit === "string" ? Number(args.limit) : undefined
  const dryRun = args["dry-run"] === true
  const supabase = getServiceClient()

  await ensureSource(supabase, adapter)

  const { data: market, error: marketErr } = await supabase
    .from("markets")
    .select("slug,name")
    .eq("slug", marketSlug)
    .single()
  if (marketErr || !market) {
    console.error(`Unknown market "${marketSlug}": ${marketErr?.message ?? "not found"}`)
    process.exit(1)
  }

  const { data: run, error: runErr } = await supabase
    .from("ingestion_runs")
    .insert({
      source_slug: adapter.slug,
      market_slug: marketSlug,
      status: "running",
      metadata: { dry_run: dryRun, limit: limit ?? null },
    })
    .select("id")
    .single()
  if (runErr) throw new Error(`create ingestion_run: ${runErr.message}`)
  const runId = run.id as string

  const started = Date.now()
  const log = (msg: string) => console.log(msg)

  console.log(
    `\n${adapter.name} -> ${market.name}${dryRun ? "  [DRY RUN]" : ""}` +
      `${limit ? `  [limit ${limit}]` : ""}\nrun ${runId}\n`,
  )

  resetMarketResolutionStats()

  let result: AdapterResult | null = null
  let fatal: string | null = null

  try {
    result = await adapter.run({ marketSlug, supabase, runId, log, limit, dryRun })
  } catch (e) {
    fatal = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e)
  }

  const elapsed = ((Date.now() - started) / 1000).toFixed(1)
  const resolution = marketResolutionMetadata()

  const status = fatal ? "failed" : (result?.errors.length ?? 0) > 0 ? "partial" : "success"

  const { error: completeErr } = await supabase
    .from("ingestion_runs")
    .update({
      completed_at: new Date().toISOString(),
      status,
      records_seen: result?.seen ?? 0,
      records_created: result?.created ?? 0,
      records_updated: result?.updated ?? 0,
      records_skipped: result?.skipped ?? 0,
      error_message: fatal ?? (result?.errors.length ? result.errors.slice(0, 20).join("; ") : null),
      metadata: {
        dry_run: dryRun,
        limit: limit ?? null,
        elapsed_seconds: Number(elapsed),
        error_count: result?.errors.length ?? (fatal ? 1 : 0),
        ...resolution,
        ...(result?.metadata ?? {}),
      },
    })
    .eq("id", runId)
  if (completeErr) console.error(`WARNING: could not finalise run: ${completeErr.message}`)

  const mr = resolution.market_resolution
  console.log("\n" + "-".repeat(58))
  console.log(`${pad("status", 22)}${status}`)
  console.log(`${pad("elapsed", 22)}${elapsed}s`)
  console.log(`${pad("seen", 22)}${result?.seen ?? 0}`)
  console.log(`${pad("created", 22)}${result?.created ?? 0}`)
  console.log(`${pad("updated", 22)}${result?.updated ?? 0}`)
  console.log(`${pad("skipped", 22)}${result?.skipped ?? 0}`)
  console.log(`${pad("errors", 22)}${result?.errors.length ?? (fatal ? 1 : 0)}`)
  console.log(`${pad("market resolved", 22)}${mr.resolved}`)
  console.log(`${pad("  degraded (no city)", 22)}${mr.degraded_no_city}`)
  console.log(`${pad("  unresolved", 22)}${mr.unresolved}`)
  console.log("-".repeat(58))

  if (result?.errors.length) {
    console.log(`\nfirst ${Math.min(5, result.errors.length)} errors:`)
    result.errors.slice(0, 5).forEach((e) => console.log(`  - ${e}`))
  }
  if (fatal) {
    console.error(`\nFATAL: ${fatal}`)
    process.exit(1)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
