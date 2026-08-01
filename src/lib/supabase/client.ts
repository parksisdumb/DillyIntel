import { createBrowserClient } from "@supabase/ssr"

/**
 * Supabase client for use in Client Components.
 *
 * Reads only NEXT_PUBLIC_* env vars, so everything here is safe to ship to the
 * browser. Row-level security is the only thing protecting this client — never
 * assume a query is private just because the UI doesn't expose it.
 */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  )
}
