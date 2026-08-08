import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api/auth"
import { getOverview } from "@/lib/api/overview-data"

/**
 * GET /api/overview?market=denver
 *
 * Thin wrapper over getOverview so the route and the server-rendered page
 * always return the same shape.
 */
export const GET = withAuth(async ({ admin }, req) => {
  const url = new URL(req.url)
  const data = await getOverview(admin, url.searchParams.get("market"))
  return NextResponse.json(data)
})
