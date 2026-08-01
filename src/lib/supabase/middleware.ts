import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import type { User } from "@supabase/supabase-js"

/**
 * True once the Supabase env vars are present.
 *
 * Until credentials are filled into .env.local, updateSession reports every
 * request as signed out. That fails *closed* — protected routes bounce to
 * /login rather than silently opening up — so the shell stays navigable
 * before the project exists without ever weakening real auth.
 */
export const isSupabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
)

/**
 * Refreshes the auth token and reports who the request belongs to.
 *
 * Returns the response Supabase wrote its refreshed cookies onto. The caller
 * must either return that exact response or copy its cookies onto whatever it
 * returns instead — see src/middleware.ts. Dropping it logs the user out at
 * random once the access token expires.
 */
export async function updateSession(
  request: NextRequest,
): Promise<{ response: NextResponse; user: User | null }> {
  let response = NextResponse.next({ request })

  if (!isSupabaseConfigured) {
    return { response, user: null }
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value)
          })
          response = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options)
          })
        },
      },
    },
  )

  // getUser(), not getSession(). getSession() trusts the cookie as-is, which is
  // forgeable; getUser() revalidates the token against the Supabase auth server.
  const {
    data: { user },
  } = await supabase.auth.getUser()

  return { response, user }
}
