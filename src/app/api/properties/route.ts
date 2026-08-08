import { NextResponse } from "next/server"
import { withAuth, listParams } from "@/lib/api/auth"
import { applyPropertyFilters, PROPERTY_SORTS } from "@/lib/api/filters"

/**
 * GET /api/properties — paginated, filtered, sorted over 68,871 rows.
 *
 * The owner account is resolved in a second batched query rather than a nested
 * PostgREST select: account_properties is a join table, and embedding it turns
 * the sort into a nested-loop that ignores the property indexes.
 */
const SELECT =
  "id,address,city,county,state,postal_code,market_slug,property_type,property_subtype," +
  "building_sqft,units,year_built,assessed_value,latitude,longitude,parcel_id," +
  "owner_name_raw,primary_source_slug"

export const GET = withAuth(async ({ admin }, req) => {
  const url = new URL(req.url)
  const { pageSize, sort, dir, offset, page } = listParams(url, {
    defaultSort: "building_sqft",
    allowedSorts: PROPERTY_SORTS,
    maxPageSize: 200,
  })

  let q = admin.from("properties").select(SELECT, { count: "exact" })
  q = applyPropertyFilters(q, url)
  q = q.order(sort, { ascending: dir === "asc", nullsFirst: false }).order("id", { ascending: true })

  const { data, error, count } = await q.range(offset, offset + pageSize - 1)
  if (error) throw new Error(error.message)

  // PostgREST types a string select as a union that includes an error shape;
// the query is validated at runtime by `error` above.
const rows = (data ?? []) as unknown as Array<Record<string, unknown>>

  // Attach owner accounts for just this page.
  const ids = rows.map((r) => r.id as string)
  const ownerByProperty = new Map<string, { id: string; name: string }>()
  if (ids.length) {
    const { data: links } = await admin
      .from("account_properties")
      .select("property_id,accounts(id,name)")
      .in("property_id", ids)
    for (const l of links ?? []) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const acct = (l as any).accounts
      if (acct) ownerByProperty.set(String(l.property_id), { id: acct.id, name: acct.name })
    }
  }

  return NextResponse.json({
    rows: rows.map((r) => ({ ...r, owner: ownerByProperty.get(String(r.id)) ?? null })),
    total: count ?? 0,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil((count ?? 0) / pageSize)),
  })
})
