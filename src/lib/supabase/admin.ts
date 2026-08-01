// Importing this module from a Client Component is a build error, not a runtime
// surprise. Do not remove — it is the enforcement behind the warning below.
import "server-only"

import { createClient } from "@supabase/supabase-js"

/**
 * Service-role Supabase client. FOR INGESTION SCRIPTS AND TRUSTED SERVER CODE ONLY.
 *
 * ⚠️  This key BYPASSES ROW-LEVEL SECURITY COMPLETELY. It can read and write
 *     every row in every table, including auth.users.
 *
 * NEVER import this into a Client Component, and never into any module that a
 * Client Component imports — the `server-only` import above will fail the build
 * if you try, but the rule matters more than the guard.
 *
 * NEVER rename SUPABASE_SERVICE_ROLE_KEY to NEXT_PUBLIC_*. That would inline the
 * key into the browser bundle and hand every visitor full database access.
 *
 * In request-handling code, prefer createClient() from ./server so that RLS and
 * the user's own permissions still apply. Reach for this only when a job
 * legitimately has no user context, such as a scheduled ingestion run.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceRoleKey) {
    throw new Error(
      "createAdminClient() requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. " +
        "Fill them into .env.local — see .env.local.example.",
    )
  }

  return createClient(url, serviceRoleKey, {
    auth: {
      // No user session to persist or refresh; this client is not a person.
      persistSession: false,
      autoRefreshToken: false,
    },
  })
}
