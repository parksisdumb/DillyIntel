import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getOverview } from "@/lib/api/overview-data"
import { OverviewView } from "@/components/overview/overview-view"

export const metadata: Metadata = {
  title: "Overview — DillyIntel",
  description: "Market intelligence for commercial contractors",
}

/**
 * Server-rendered so the data arrives with the HTML: no client fetch waterfall
 * and no loading flash on first paint.
 *
 * The proxy already gates this route, but the auth check is repeated here
 * because the next line reaches for the service-role client, which bypasses RLS
 * entirely. That ordering should never depend on middleware alone.
 */
export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ market?: string }>
}) {
  const supabase = await createClient()
  const { data: auth } = await supabase.auth.getUser()
  if (!auth.user) redirect("/login?next=%2Foverview")

  const { market } = await searchParams
  const data = await getOverview(createAdminClient(), market ?? null)

  return <OverviewView data={data} market={market ?? "all"} />
}
