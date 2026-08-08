import "server-only"

import { NextResponse } from "next/server"
import type { SupabaseClient, User } from "@supabase/supabase-js"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * The auth boundary for every data route.
 *
 * Intel tables (accounts, properties, signals, …) have RLS enabled with ZERO
 * policies, so anon and authenticated see nothing at all. Reading them requires
 * the service-role client, which bypasses RLS entirely — which means the auth
 * check is the only thing standing between a request and the whole dataset.
 *
 * withAuth makes that ordering structural rather than a convention: the handler
 * never receives an admin client unless getUser() has already succeeded. There
 * is no code path that hands out `admin` first and checks later.
 *
 * getUser(), not getSession(): getSession trusts the cookie as presented, which
 * is forgeable. getUser revalidates the token against the auth server.
 */
export type AuthedContext = {
  user: User
  /** Service-role client. Bypasses RLS — only reachable after auth succeeds. */
  admin: SupabaseClient
}

type Handler<T> = (ctx: AuthedContext, req: Request, params: T) => Promise<Response>

export function withAuth<T = unknown>(handler: Handler<T>) {
  return async (req: Request, ctx?: { params: Promise<T> }): Promise<Response> => {
    let user: User | null = null
    try {
      const supabase = await createClient()
      const { data, error } = await supabase.auth.getUser()
      if (error || !data.user) user = null
      else user = data.user
    } catch {
      user = null
    }

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const params = ctx?.params ? await ctx.params : ({} as T)

    try {
      return await handler({ user, admin: createAdminClient() }, req, params)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      // Log server-side; return a generic message so a failed query never leaks
      // schema details or connection strings to the browser.
      console.error(`[api] ${req.method} ${new URL(req.url).pathname}:`, message)
      return NextResponse.json({ error: "Request failed" }, { status: 500 })
    }
  }
}

/** Parsed, clamped list params. Server-side pagination is mandatory here. */
export type ListParams = {
  page: number
  pageSize: number
  sort: string
  dir: "asc" | "desc"
  offset: number
}

export function listParams(
  url: URL,
  opts: { defaultSort: string; maxPageSize?: number; allowedSorts: string[] },
): ListParams {
  const max = opts.maxPageSize ?? 200
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1)
  const requested = Number(url.searchParams.get("pageSize") ?? 50) || 50
  const pageSize = Math.min(Math.max(1, requested), max)

  // Sort column is whitelisted, never interpolated from user input.
  const rawSort = url.searchParams.get("sort") ?? opts.defaultSort
  const sort = opts.allowedSorts.includes(rawSort) ? rawSort : opts.defaultSort
  const dir = url.searchParams.get("dir") === "asc" ? "asc" : "desc"

  return { page, pageSize, sort, dir, offset: (page - 1) * pageSize }
}

/** Multi-value query param: ?type=a&type=b or ?type=a,b */
export function multi(url: URL, key: string): string[] {
  const all = url.searchParams.getAll(key).flatMap((v) => v.split(","))
  return all.map((v) => v.trim()).filter(Boolean)
}

export function num(url: URL, key: string): number | null {
  const v = url.searchParams.get(key)
  if (v === null || v === "") return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

export function bool(url: URL, key: string): boolean {
  return url.searchParams.get(key) === "true"
}
