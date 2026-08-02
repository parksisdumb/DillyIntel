import type { SupabaseClient } from "@supabase/supabase-js"
import { normalizeAddress, normalizeName } from "./adapter"

/**
 * Idempotent write helpers.
 *
 * Two rules hold everywhere in this file:
 *
 *   1. Re-running an adapter must not duplicate. Every helper looks up by a
 *      stable natural key before inserting.
 *   2. Human-verified data outranks machine-inferred data. When a row is
 *      is_verified = true and the incoming record is not, we only backfill
 *      fields that are currently empty — a registry keyword guess never
 *      overwrites a hand-checked address.
 *
 * updated_at is maintained by BEFORE UPDATE triggers on accounts,
 * account_locations, people, and properties, so it advances on every write here
 * without the callers setting it.
 */

export type UpsertOutcome = { id: string; created: boolean }

type Row = Record<string, unknown>

function isEmpty(v: unknown): boolean {
  return (
    v === null ||
    v === undefined ||
    (typeof v === "string" && v.trim() === "") ||
    (Array.isArray(v) && v.length === 0)
  )
}

/**
 * Build the patch for an existing row.
 *
 * protectExisting = true means "only fill holes". That is the verified-row
 * case: the row was checked by a person, so incoming inference may add missing
 * facts but may not replace present ones.
 */
function buildPatch(existing: Row, incoming: Row, protectExisting: boolean): Row {
  const patch: Row = {}
  for (const [key, value] of Object.entries(incoming)) {
    if (isEmpty(value)) continue
    if (isEmpty(existing[key])) {
      patch[key] = value
    } else if (!protectExisting && existing[key] !== value) {
      patch[key] = value
    }
  }
  return patch
}

// ---------------------------------------------------------------------------
// ACCOUNTS
// ---------------------------------------------------------------------------

export type AccountInput = {
  name: string
  legal_name?: string | null
  account_type: string
  segments?: string[]
  address?: string | null
  city?: string | null
  state?: string | null
  postal_code?: string | null
  county?: string | null
  market_slug?: string | null
  region_slug?: string | null
  website?: string | null
  phone?: string | null
  description?: string | null
  is_national?: boolean
  is_local_office?: boolean
  hq_city?: string | null
  hq_state?: string | null
  registry_entity_id?: string | null
  registry_status?: string | null
  registry_formation_date?: string | null
  registry_agent_name?: string | null
  registry_agent_address?: string | null
  primary_source_slug: string
  source_record_id?: string | null
  confidence?: number
  is_verified?: boolean
}

/**
 * Match order: (normalized_name, state), then (primary_source_slug,
 * source_record_id).
 *
 * Name-first is deliberate. The whole point of running SOS after manual-seed is
 * that "CBRE INC" from the registry must land on the hand-seeded CBRE account
 * rather than beside it. Matching on source id first would defeat that, because
 * a registry record has no manual-seed id.
 */
export async function upsertAccount(
  supabase: SupabaseClient,
  data: AccountInput,
): Promise<UpsertOutcome> {
  const normalized = normalizeName(data.name)
  if (!normalized) throw new Error(`Account name normalizes to empty: "${data.name}"`)

  let existing: Row | null = null

  const byName = await supabase
    .from("accounts")
    .select("*")
    .eq("normalized_name", normalized)
    .eq("state", data.state ?? "CO")
    .limit(1)
  if (byName.error) throw new Error(`account lookup by name: ${byName.error.message}`)
  if (byName.data?.length) existing = byName.data[0] as Row

  if (!existing && data.source_record_id) {
    const bySource = await supabase
      .from("accounts")
      .select("*")
      .eq("primary_source_slug", data.primary_source_slug)
      .eq("source_record_id", data.source_record_id)
      .limit(1)
    if (bySource.error) throw new Error(`account lookup by source: ${bySource.error.message}`)
    if (bySource.data?.length) existing = bySource.data[0] as Row
  }

  const incoming: Row = { ...data, normalized_name: normalized }
  delete (incoming as { name?: unknown }).name

  if (existing) {
    const incomingVerified = data.is_verified === true
    const protect = existing.is_verified === true && !incomingVerified

    const patch = buildPatch(existing, incoming, protect)

    // Never downgrade: a verified row stays verified, and confidence only rises.
    delete patch.is_verified
    if (incomingVerified) patch.is_verified = true
    const existingConf = Number(existing.confidence ?? 0)
    const incomingConf = Number(data.confidence ?? 0)
    if (incomingConf > existingConf) patch.confidence = incomingConf
    else delete patch.confidence

    // primary_source_slug is write-once. Before Phase 3 a higher-confidence
    // adapter would overwrite it, erasing where the row actually came from —
    // permit data claimed accounts the registry had created. Contribution is
    // now recorded additively instead.
    delete patch.primary_source_slug
    delete patch.source_record_id
    const priorSources = Array.isArray(existing.contributing_sources)
      ? (existing.contributing_sources as string[])
      : []
    if (!priorSources.includes(data.primary_source_slug)) {
      patch.contributing_sources = [...priorSources, data.primary_source_slug]
    }

    // The display name follows only when the row is not verified.
    if (!protect && data.name && existing.name !== data.name) patch.name = data.name

    if (Object.keys(patch).length === 0) {
      return { id: existing.id as string, created: false }
    }

    const { error } = await supabase.from("accounts").update(patch).eq("id", existing.id)
    if (error) throw new Error(`account update: ${error.message}`)
    return { id: existing.id as string, created: false }
  }

  const { data: inserted, error } = await supabase
    .from("accounts")
    .insert({
      ...incoming,
      name: data.name,
      normalized_name: normalized,
      contributing_sources: [data.primary_source_slug],
    })
    .select("id")
    .single()
  if (error) throw new Error(`account insert "${data.name}": ${error.message}`)
  return { id: inserted.id as string, created: true }
}

// ---------------------------------------------------------------------------
// ACCOUNT LOCATIONS
// ---------------------------------------------------------------------------

export type AccountLocationInput = {
  location_type?: string
  location_name?: string | null
  address?: string | null
  address_line2?: string | null
  city?: string | null
  state?: string | null
  postal_code?: string | null
  county?: string | null
  latitude?: number | null
  longitude?: number | null
  market_slug?: string | null
  region_slug?: string | null
  phone?: string | null
  email?: string | null
  employee_count?: number | null
  is_primary?: boolean
  is_active?: boolean
  primary_source_slug?: string | null
  source_url?: string | null
  confidence?: number
  is_verified?: boolean
  notes?: string | null
}

/**
 * Match on (account_id, normalized address).
 *
 * account_locations has no normalized_address column, so normalization happens
 * here against the account's own locations. That set is tiny — a national firm
 * has a handful of Front Range offices — so the fetch-and-compare is cheaper
 * than the schema change would be.
 *
 * A location with no street address cannot be matched that way, so it falls
 * back to (market_slug, location_name) to stay idempotent.
 */
export async function upsertAccountLocation(
  supabase: SupabaseClient,
  accountId: string,
  data: AccountLocationInput,
): Promise<UpsertOutcome> {
  const { data: siblings, error: listErr } = await supabase
    .from("account_locations")
    .select("*")
    .eq("account_id", accountId)
  if (listErr) throw new Error(`location lookup: ${listErr.message}`)

  const rows = (siblings ?? []) as Row[]
  const wantAddr = data.address ? normalizeAddress(data.address) : null

  const existing =
    rows.find((r) => {
      if (wantAddr) {
        return r.address ? normalizeAddress(String(r.address)) === wantAddr : false
      }
      // Addressless: identity is market + location name.
      return (
        !r.address &&
        r.market_slug === (data.market_slug ?? null) &&
        (r.location_name ?? null) === (data.location_name ?? null)
      )
    }) ?? null

  // First active location in this market becomes primary unless one already is.
  const marketHasPrimary = rows.some(
    (r) => r.market_slug === data.market_slug && r.is_primary === true && r.is_active !== false,
  )
  const isPrimary = data.is_primary ?? !marketHasPrimary

  if (existing) {
    const protect = existing.is_verified === true && data.is_verified !== true
    const patch = buildPatch(existing, { ...data, is_primary: isPrimary } as Row, protect)
    delete patch.is_primary // never flip primary on an existing row implicitly
    if (Object.keys(patch).length === 0) return { id: existing.id as string, created: false }

    const { error } = await supabase.from("account_locations").update(patch).eq("id", existing.id)
    if (error) throw new Error(`location update: ${error.message}`)
    return { id: existing.id as string, created: false }
  }

  const { data: inserted, error } = await supabase
    .from("account_locations")
    .insert({ ...data, account_id: accountId, is_primary: isPrimary })
    .select("id")
    .single()
  if (error) throw new Error(`location insert: ${error.message}`)
  return { id: inserted.id as string, created: true }
}

// ---------------------------------------------------------------------------
// PEOPLE
// ---------------------------------------------------------------------------

export type PersonInput = {
  full_name: string
  first_name?: string | null
  last_name?: string | null
  title?: string | null
  role_category?: string | null
  is_decision_maker?: boolean
  linkedin_url?: string | null
  bio?: string | null
  account_location_id?: string | null
  market_slug?: string | null
  primary_source_slug?: string | null
  source_url?: string | null
  confidence?: number
  is_verified?: boolean
}

/** Match on (account_id, full_name), case-insensitively. */
export async function upsertPerson(
  supabase: SupabaseClient,
  accountId: string,
  data: PersonInput,
): Promise<UpsertOutcome> {
  const { data: found, error: lookupErr } = await supabase
    .from("people")
    .select("*")
    .eq("account_id", accountId)
    .ilike("full_name", data.full_name)
    .limit(1)
  if (lookupErr) throw new Error(`person lookup: ${lookupErr.message}`)

  const existing = (found?.[0] as Row) ?? null

  if (existing) {
    const protect = existing.is_verified === true && data.is_verified !== true
    const patch = buildPatch(existing, data as Row, protect)
    if (Object.keys(patch).length === 0) return { id: existing.id as string, created: false }
    const { error } = await supabase.from("people").update(patch).eq("id", existing.id)
    if (error) throw new Error(`person update: ${error.message}`)
    return { id: existing.id as string, created: false }
  }

  const { data: inserted, error } = await supabase
    .from("people")
    .insert({ ...data, account_id: accountId })
    .select("id")
    .single()
  if (error) throw new Error(`person insert: ${error.message}`)
  return { id: inserted.id as string, created: true }
}

// ---------------------------------------------------------------------------
// PROPERTIES
// ---------------------------------------------------------------------------

export type PropertyInput = {
  address: string
  city?: string | null
  state?: string | null
  postal_code?: string | null
  county?: string | null
  market_slug?: string | null
  latitude?: number | null
  longitude?: number | null
  building_name?: string | null
  property_type?: string | null
  building_sqft?: number | null
  units?: number | null
  year_built?: number | null
  parcel_id?: string | null
  owner_name_raw?: string | null
  primary_source_slug: string
  source_record_id?: string | null
  confidence?: number
  is_verified?: boolean
}

/** Match on (primary_source_slug, source_record_id), then (normalized_address, city, state). */
export async function upsertProperty(
  supabase: SupabaseClient,
  data: PropertyInput,
): Promise<UpsertOutcome> {
  const normalized = normalizeAddress(data.address)
  let existing: Row | null = null

  if (data.source_record_id) {
    const bySource = await supabase
      .from("properties")
      .select("*")
      .eq("primary_source_slug", data.primary_source_slug)
      .eq("source_record_id", data.source_record_id)
      .limit(1)
    if (bySource.error) throw new Error(`property lookup by source: ${bySource.error.message}`)
    if (bySource.data?.length) existing = bySource.data[0] as Row
  }

  if (!existing) {
    let q = supabase.from("properties").select("*").eq("normalized_address", normalized)
    q = data.city ? q.eq("city", data.city) : q.is("city", null)
    q = data.state ? q.eq("state", data.state) : q.is("state", null)
    const byAddr = await q.limit(1)
    if (byAddr.error) throw new Error(`property lookup by address: ${byAddr.error.message}`)
    if (byAddr.data?.length) existing = byAddr.data[0] as Row
  }

  const incoming: Row = { ...data, normalized_address: normalized }

  if (existing) {
    const protect = existing.is_verified === true && data.is_verified !== true
    const patch = buildPatch(existing, incoming, protect)
    if (Object.keys(patch).length === 0) return { id: existing.id as string, created: false }
    const { error } = await supabase.from("properties").update(patch).eq("id", existing.id)
    if (error) throw new Error(`property update: ${error.message}`)
    return { id: existing.id as string, created: false }
  }

  const { data: inserted, error } = await supabase
    .from("properties")
    .insert(incoming)
    .select("id")
    .single()
  if (error) throw new Error(`property insert: ${error.message}`)
  return { id: inserted.id as string, created: true }
}

// ---------------------------------------------------------------------------
// SIGNALS
// ---------------------------------------------------------------------------

export type SignalInput = {
  signal_type: string
  title: string
  description?: string | null
  occurred_at: string
  expires_at?: string | null
  market_slug?: string | null
  state?: string | null
  county?: string | null
  city?: string | null
  postal_code?: string | null
  latitude?: number | null
  longitude?: number | null
  radius_miles?: number | null
  severity?: number | null
  estimated_value?: number | null
  metadata?: Record<string, unknown>
  url?: string | null
  source_slug: string
  source_record_id: string
}

/**
 * Match on (source_slug, source_record_id), which carries a UNIQUE constraint,
 * so this delegates to a real upsert rather than a read-then-write race.
 */
export async function upsertSignal(
  supabase: SupabaseClient,
  data: SignalInput,
): Promise<UpsertOutcome> {
  const { data: before } = await supabase
    .from("signals")
    .select("id")
    .eq("source_slug", data.source_slug)
    .eq("source_record_id", data.source_record_id)
    .limit(1)
  const existed = Boolean(before?.length)

  const { data: row, error } = await supabase
    .from("signals")
    .upsert(data, { onConflict: "source_slug,source_record_id" })
    .select("id")
    .single()
  if (error) throw new Error(`signal upsert: ${error.message}`)
  return { id: row.id as string, created: !existed }
}

// ---------------------------------------------------------------------------
// LINKS
// ---------------------------------------------------------------------------

export async function linkAccountProperty(
  supabase: SupabaseClient,
  accountId: string,
  propertyId: string,
  relationship: string,
  locationId?: string | null,
  sourceSlug?: string | null,
  confidence = 0.5,
): Promise<void> {
  const { error } = await supabase.from("account_properties").upsert(
    {
      account_id: accountId,
      property_id: propertyId,
      relationship,
      account_location_id: locationId ?? null,
      source_slug: sourceSlug ?? null,
      confidence,
    },
    { onConflict: "account_id,property_id,relationship" },
  )
  if (error) throw new Error(`link account-property: ${error.message}`)
}

export async function linkSignalAccount(
  supabase: SupabaseClient,
  signalId: string,
  accountId: string,
  reason: string,
  confidence = 0.5,
): Promise<void> {
  const { error } = await supabase.from("signal_accounts").upsert(
    { signal_id: signalId, account_id: accountId, link_reason: reason, confidence },
    { onConflict: "signal_id,account_id" },
  )
  if (error) throw new Error(`link signal-account: ${error.message}`)
}

export async function linkSignalProperty(
  supabase: SupabaseClient,
  signalId: string,
  propertyId: string,
  distanceMiles?: number | null,
): Promise<void> {
  const { error } = await supabase.from("signal_properties").upsert(
    { signal_id: signalId, property_id: propertyId, distance_miles: distanceMiles ?? null },
    { onConflict: "signal_id,property_id" },
  )
  if (error) throw new Error(`link signal-property: ${error.message}`)
}
