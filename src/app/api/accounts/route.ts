import { NextResponse } from "next/server"
import { withAuth, listParams } from "@/lib/api/auth"
import { applyAccountFilters, ACCOUNT_SORTS } from "@/lib/api/filters"

/**
 * GET /api/accounts — paginated, filtered, sorted.
 *
 * Server-side pagination is mandatory: there are ~28,900 accounts and the
 * browser must never receive them all. pageSize is clamped to 200 regardless
 * of what the caller asks for.
 */
const SELECT =
  "id,name,account_type,market_slug,markets_present,properties_managed_count,sqft_managed," +
  "priority_score,score_portfolio,score_permit_activity,score_type_fit,score_frequency," +
  "score_reachability,data_completeness,address,city,state,postal_code,phone,website," +
  "is_verified,tags,total_permit_count,permit_count_12mo"

export const GET = withAuth(async ({ admin }, req) => {
  const url = new URL(req.url)
  const { pageSize, sort, dir, offset, page } = listParams(url, {
    defaultSort: "priority_score",
    allowedSorts: ACCOUNT_SORTS,
    maxPageSize: 200,
  })

  let q = admin.from("accounts").select(SELECT, { count: "exact" })
  q = applyAccountFilters(q, url)

  // Secondary sort keeps pagination stable — without a tiebreaker, rows with
  // equal scores can reshuffle between pages and appear twice or not at all.
  q = q.order(sort, { ascending: dir === "asc", nullsFirst: false }).order("id", { ascending: true })

  const { data, error, count } = await q.range(offset, offset + pageSize - 1)
  if (error) throw new Error(error.message)

  return NextResponse.json({
    rows: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil((count ?? 0) / pageSize)),
  })
})
