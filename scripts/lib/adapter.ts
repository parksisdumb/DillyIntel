import type { SupabaseClient } from "@supabase/supabase-js"

/**
 * The one contract every data source implements.
 *
 * Adding a market to an existing source should be a config entry plus a
 * supportedMarkets addition — never a new adapter. If you find yourself copying
 * an adapter to change a city, the config is in the wrong place.
 */
export interface SourceAdapter {
  slug: string
  name: string
  sourceType: string
  supportedMarkets: string[]
  run(ctx: RunContext): Promise<AdapterResult>
}

export interface RunContext {
  marketSlug: string
  supabase: SupabaseClient
  runId: string
  log: (msg: string) => void
  limit?: number
  dryRun?: boolean
}

export interface AdapterResult {
  seen: number
  created: number
  updated: number
  skipped: number
  errors: string[]
  metadata: Record<string, unknown>
}

export function emptyResult(): AdapterResult {
  return { seen: 0, created: 0, updated: 0, skipped: 0, errors: [], metadata: {} }
}

/** Progress cadence required of every adapter. */
export const PROGRESS_EVERY = 500

export function reportProgress(
  ctx: RunContext,
  seen: number,
  suffix = "",
): void {
  if (seen > 0 && seen % PROGRESS_EVERY === 0) {
    ctx.log(`  ...${seen} records${suffix ? " " + suffix : ""}`)
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Fetch JSON with retries and backoff.
 *
 * Public open-data endpoints fail in ways that look like success: ArcGIS in
 * particular returns HTTP 200 with an {error:{...}} body, and intermittently
 * returns an empty feature array for a page that genuinely has rows. Callers
 * must still probe counts to catch the latter; this only handles transport and
 * error-shaped bodies.
 */
export async function fetchJsonWithRetry<T>(
  url: string,
  opts: { attempts?: number; baseDelayMs?: number; label?: string } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 4
  const baseDelay = opts.baseDelayMs ?? 500
  let lastErr: unknown

  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" } })
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
      const body = (await res.json()) as T & { error?: { message?: string } }
      if (body && typeof body === "object" && "error" in body && body.error) {
        throw new Error(`API error body: ${JSON.stringify(body.error).slice(0, 200)}`)
      }
      return body
    } catch (e) {
      lastErr = e
      if (i < attempts) await sleep(baseDelay * 2 ** (i - 1))
    }
  }
  throw new Error(
    `${opts.label ?? "fetch"} failed after ${attempts} attempts: ${String(lastErr)}`,
  )
}

/** Uppercase, punctuation-stripped, whitespace-collapsed. Used for match keys. */
export function normalizeName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[.,''"()]/g, "")
    .replace(/\b(LLC|L\.L\.C|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LP|LLP|LTD|PLLC|PC)\b/g, "")
    .replace(/[^A-Z0-9&\- ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/** Uppercase, collapsed, common street suffixes standardised. For dedup only. */
export function normalizeAddress(address: string): string {
  return address
    .toUpperCase()
    .replace(/[.,#]/g, " ")
    .replace(/\b(STREET)\b/g, "ST")
    .replace(/\b(AVENUE)\b/g, "AVE")
    .replace(/\b(BOULEVARD)\b/g, "BLVD")
    .replace(/\b(DRIVE)\b/g, "DR")
    .replace(/\b(ROAD)\b/g, "RD")
    .replace(/\b(PLACE)\b/g, "PL")
    .replace(/\b(PARKWAY)\b/g, "PKWY")
    .replace(/\b(SUITE|STE)\b/g, "STE")
    .replace(/\b(NORTH)\b/g, "N")
    .replace(/\b(SOUTH)\b/g, "S")
    .replace(/\b(EAST)\b/g, "E")
    .replace(/\b(WEST)\b/g, "W")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}
