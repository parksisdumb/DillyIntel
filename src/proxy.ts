import { NextResponse, type NextRequest } from "next/server"
import { updateSession } from "@/lib/supabase/middleware"

/**
 * Route protection.
 *
 * Next 16 renamed the `middleware` file convention to `proxy` — same execution
 * model, same edge runtime, different filename and export name. `middleware.ts`
 * still works but warns on every build, so this repo starts on the current one.
 */

/** Where signed-in users land. `(app)` is a route group, so it adds no URL segment. */
const APP_HOME = "/overview"

/** Reachable signed out. Everything else requires a session. */
const PUBLIC_PATHS = new Set(["/", "/login"])
const PUBLIC_PREFIXES = ["/auth"]

function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true
  return PUBLIC_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

/**
 * Redirect while preserving the refreshed auth cookies.
 *
 * updateSession may have rotated the access token onto `sessionResponse`. A
 * bare NextResponse.redirect() would discard those cookies and log the user
 * out mid-navigation, so they are copied across explicitly.
 */
function redirectTo(
  request: NextRequest,
  pathname: string,
  sessionResponse: NextResponse,
  returnTo?: string,
): NextResponse {
  const url = request.nextUrl.clone()
  url.pathname = pathname
  url.search = ""
  if (returnTo && returnTo !== "/") {
    url.searchParams.set("next", returnTo)
  }

  const response = NextResponse.redirect(url)
  for (const cookie of sessionResponse.cookies.getAll()) {
    response.cookies.set(cookie)
  }
  return response
}

export async function proxy(request: NextRequest) {
  // Refreshes the token and validates it via getUser() against the auth server.
  const { response, user } = await updateSession(request)
  const { pathname } = request.nextUrl

  // API routes authenticate themselves via withAuth and answer with JSON.
  // Redirecting them to an HTML login page gives callers a 307 and a page of
  // markup where they expected a 401 and an error body — fetch() follows the
  // redirect and reports a confusing 200. Let them through; every data route
  // checks auth before it touches the service-role client.
  if (pathname.startsWith("/api/")) {
    return response
  }

  if (user && pathname === "/login") {
    return redirectTo(request, APP_HOME, response)
  }

  if (!user && !isPublic(pathname)) {
    return redirectTo(request, "/login", response, pathname)
  }

  return response
}

export const config = {
  matcher: [
    /*
     * Everything except Next internals and static assets. Auth checks on image
     * requests would be pure overhead, and _next/* is framework-owned.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff|woff2|ttf)$).*)",
  ],
}
