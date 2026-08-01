import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"

/**
 * Supabase client for Server Components, Route Handlers, and Server Actions.
 *
 * Runs as the signed-in user (anon key + their session cookie), so row-level
 * security still applies. For ingestion work that must bypass RLS, use
 * createAdminClient() from ./admin instead.
 *
 * Must be created per-request — never hoist this into a module-level singleton,
 * or one user's session will leak into another's request.
 */
export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options)
            })
          } catch {
            // Called from a Server Component, which cannot set cookies.
            // Safe to ignore: middleware refreshes the session on every request.
          }
        },
      },
    },
  )
}
