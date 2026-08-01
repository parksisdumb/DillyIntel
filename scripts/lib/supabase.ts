import { createClient, type SupabaseClient } from "@supabase/supabase-js"

/**
 * Service-role Supabase client for ingestion scripts running under plain Node.
 *
 * Deliberately NOT src/lib/supabase/admin.ts. That module opens with
 * `import "server-only"`, whose package entry throws unconditionally outside a
 * React Server Component — importing it from a Node script fails on the first
 * line. The guard is correct for the Next app and useless here, so scripts get
 * their own client.
 *
 * Same warning applies: this key bypasses row-level security completely. It
 * exists because ingestion has no user context, and every intel table is
 * RLS-denied to anon and authenticated.
 *
 * Run scripts through tsx, which resolves extensionless TypeScript imports the
 * way the rest of the repo writes them:
 *   npx tsx --env-file=.env.local scripts/<name>.ts
 */
let cached: SupabaseClient | null = null

export function getServiceClient(): SupabaseClient {
  if (cached) return cached

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Ingestion requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. " +
        "Run with: node --env-file=.env.local scripts/<name>.ts",
    )
  }

  cached = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return cached
}
