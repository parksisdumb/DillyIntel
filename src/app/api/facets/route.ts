import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api/auth"

/**
 * GET /api/facets — distinct filter values with counts, for the sidebars.
 *
 * One RPC returning a single JSON row. Computing these client-side would mean
 * shipping every account and property to the browser to run a group-by.
 */
export const GET = withAuth(async ({ admin }) => {
  const { data, error } = await admin.rpc("filter_facets")
  if (error) throw new Error(error.message)
  return NextResponse.json(data ?? {})
})
