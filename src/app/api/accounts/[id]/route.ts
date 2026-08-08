import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api/auth"

/**
 * GET /api/accounts/[id] — everything the detail panel shows.
 *
 * Fetched in parallel; the panel is one of the few places where a handful of
 * extra round trips would be visible to a rep waiting on a click.
 *
 * Properties are capped at 500 — an account can own 500+ parcels and the panel
 * shows a table, not the whole portfolio. The count comes from the account row.
 */
export const GET = withAuth<{ id: string }>(async ({ admin }, req, { id }) => {
  const { data: account, error } = await admin
    .from("accounts").select("*").eq("id", id).single()
  if (error || !account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 })
  }

  const [locations, people, propertyLinks, signalLinks, aliases, claims, parent, children, activity] =
    await Promise.all([
      admin.from("account_locations").select("*").eq("account_id", id).order("is_primary", { ascending: false }),
      admin.from("people").select("*").eq("account_id", id).order("is_decision_maker", { ascending: false }),
      admin
        .from("account_properties")
        .select("relationship,confidence,properties(id,address,city,county,state,postal_code,property_type,property_subtype,building_sqft,year_built,assessed_value,units,latitude,longitude,parcel_id)")
        .eq("account_id", id)
        .limit(500),
      admin
        .from("signal_accounts")
        .select("link_reason,confidence,signals(id,signal_type,title,occurred_at,estimated_value,city,metadata,url)")
        .eq("account_id", id)
        .limit(100),
      admin.from("account_aliases").select("alias,alias_type,source_slug,confidence").eq("account_id", id),
      admin.from("account_claims").select("*").eq("account_id", id).order("claim_value", { ascending: false }),
      account.parent_account_id
        ? admin.from("accounts").select("id,name,account_type").eq("id", account.parent_account_id).single()
        : Promise.resolve({ data: null }),
      admin.from("accounts").select("id,name,account_type,properties_managed_count").eq("parent_account_id", id).limit(50),
      admin.from("account_activity").select("*").eq("account_id", id).limit(1),
    ])

  const properties = (propertyLinks.data ?? [])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((r: any) => ({ ...r.properties, relationship: r.relationship }))
    .filter((p) => p?.id)

  const signals = (signalLinks.data ?? [])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((r: any) => ({ ...r.signals, linkReason: r.link_reason }))
    .filter((s) => s?.id)
    .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)))

  // Portfolio summary computed from the returned rows, so what the header says
  // always matches the table beneath it.
  const withSqft = properties.filter((p) => p.building_sqft > 0)
  const withYear = properties.filter((p) => p.year_built > 1800)
  const typeBreakdown = properties.reduce<Record<string, number>>((acc, p) => {
    const k = p.property_type ?? "other"
    acc[k] = (acc[k] ?? 0) + 1
    return acc
  }, {})

  return NextResponse.json({
    account,
    locations: locations.data ?? [],
    people: people.data ?? [],
    properties,
    signals,
    aliases: aliases.data ?? [],
    claims: claims.data ?? [],
    parent: parent.data ?? null,
    children: children.data ?? [],
    activity: activity.data?.[0] ?? null,
    portfolio: {
      count: account.properties_managed_count ?? 0,
      shown: properties.length,
      sqft: account.sqft_managed ?? 0,
      avgYearBuilt: withYear.length
        ? Math.round(withYear.reduce((s, p) => s + p.year_built, 0) / withYear.length)
        : null,
      sqftCoverage: properties.length ? withSqft.length / properties.length : 0,
      typeBreakdown,
    },
  })
})
