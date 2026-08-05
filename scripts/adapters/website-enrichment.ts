import type { AdapterResult, RunContext, SourceAdapter } from "../lib/adapter"
import { emptyResult, sleep } from "../lib/adapter"

/**
 * Company website enrichment.
 *
 * Fetches an account's own public site for portfolio claims, phone, people, and
 * profile fields. Portfolio size is the model's #1 factor and is null on almost
 * every account, and a manager's own site is usually the only place the number
 * is stated.
 *
 * Conduct rules, enforced not aspirational:
 *   - robots.txt fetched once per host and obeyed for our own user-agent
 *   - 2s between requests to the same host, single-threaded per host
 *   - 15s timeout per page, 8 pages per domain maximum
 *   - identifying User-Agent with a contact address
 *   - any 403 or 429 abandons the whole domain immediately
 *   - only public pages: nothing behind a login, no form submission
 *
 * Every claim is stored with the raw sentence and the URL it came from, so a
 * number can be checked rather than trusted.
 */

const SOURCE_SLUG = "website_enrichment"
const USER_AGENT =
  "DillyIntelBot/1.0 (+market research; contact team@dillyos.com)"
const PER_HOST_DELAY_MS = 2000
const PAGE_TIMEOUT_MS = 15000
const MAX_PAGES_PER_DOMAIN = 8

const CANDIDATE_PATHS = [
  "/", "/about", "/about-us", "/company", "/portfolio", "/properties",
  "/our-properties", "/management", "/services", "/team", "/leadership",
  "/our-team", "/people", "/contact",
]

type Claim = {
  claim_type: string
  claim_value: number | null
  claim_text: string
  source_url: string
}

/* ---------------------------------------------------------------- robots -- */

type Robots = { disallow: string[]; allowed: boolean }

async function fetchRobots(origin: string): Promise<Robots> {
  try {
    const res = await fetchWithTimeout(`${origin}/robots.txt`, 8000)
    if (!res.ok) return { disallow: [], allowed: true }
    const text = await res.text()
    const disallow: string[] = []
    let applies = false
    for (const rawLine of text.split("\n")) {
      const line = rawLine.split("#")[0].trim()
      if (!line) continue
      const [rawKey, ...rest] = line.split(":")
      const key = rawKey.trim().toLowerCase()
      const value = rest.join(":").trim()
      if (key === "user-agent") {
        // Our own token first, then the wildcard group.
        applies = value === "*" || value.toLowerCase().includes("dillyintelbot")
      } else if (key === "disallow" && applies && value) {
        disallow.push(value)
      }
    }
    return { disallow, allowed: !disallow.includes("/") }
  } catch {
    // No robots.txt, or unreachable: treat as unrestricted, which is the
    // standard reading.
    return { disallow: [], allowed: true }
  }
}

function robotsAllows(robots: Robots, path: string): boolean {
  if (!robots.allowed) return false
  return !robots.disallow.some((rule) => path.startsWith(rule))
}

/* ------------------------------------------------------------------ fetch -- */

async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const controller = new AbortController()
  const t = setTimeout(() => controller.abort(), ms)
  try {
    return await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: controller.signal,
    })
  } finally {
    clearTimeout(t)
  }
}

/* ---------------------------------------------------------------- parsing -- */

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function toNumber(raw: string, unit?: string): number | null {
  const n = Number(raw.replace(/,/g, ""))
  if (!Number.isFinite(n)) return null
  const u = (unit ?? "").toLowerCase()
  if (u.startsWith("m")) return n * 1_000_000
  if (u.startsWith("b")) return n * 1_000_000_000
  if (u.startsWith("k")) return n * 1_000
  return n
}

/** Portfolio-size claims, each keeping the sentence it came from. */
function extractClaims(text: string, url: string): Claim[] {
  const claims: Claim[] = []
  const sentenceAround = (idx: number) => {
    const start = Math.max(0, text.lastIndexOf(".", idx) + 1)
    const end = text.indexOf(".", idx + 1)
    return text.slice(start, end === -1 ? Math.min(text.length, idx + 160) : end + 1).trim().slice(0, 300)
  }

  const patterns: Array<{ type: string; re: RegExp; value: (m: RegExpExecArray) => number | null }> = [
    { type: "sqft_managed",
      re: /([\d,.]+)\s*(million|billion|m\b|b\b)?\s*(?:\+\s*)?(?:square\s*feet|square\s*foot|sq\.?\s*ft\.?|sf)\b/gi,
      value: (m) => toNumber(m[1], m[2]) },
    { type: "properties_managed",
      re: /(?:manage[sd]?|own[s]?|portfolio of|oversee[s]?)\s*(?:over|more than|nearly|approximately|about)?\s*([\d,]+)\s*(?:\+\s*)?(?:commercial\s*)?(?:properties|buildings|assets)\b/gi,
      value: (m) => toNumber(m[1]) },
    { type: "properties_managed",
      re: /([\d,]+)\s*(?:\+\s*)?(?:commercial\s*)?(?:properties|buildings)\s*(?:under management|managed|in our portfolio)/gi,
      value: (m) => toNumber(m[1]) },
    { type: "units_managed",
      re: /([\d,]+)\s*(?:\+\s*)?(?:apartment\s*)?units\b/gi,
      value: (m) => toNumber(m[1]) },
    { type: "year_founded",
      re: /(?:founded|established|since)\s*(?:in)?\s*(19\d{2}|20[0-2]\d)\b/gi,
      value: (m) => toNumber(m[1]) },
    { type: "employee_count",
      re: /([\d,]+)\s*(?:\+\s*)?employees\b/gi,
      value: (m) => toNumber(m[1]) },
  ]

  for (const p of patterns) {
    let m: RegExpExecArray | null
    p.re.lastIndex = 0
    while ((m = p.re.exec(text)) !== null) {
      const v = p.value(m)
      if (v === null || v <= 0) continue
      // Reject obvious nonsense rather than store it.
      if (p.type === "year_founded" && (v < 1850 || v > 2026)) continue
      if (p.type === "sqft_managed" && v < 1000) continue
      if (p.type === "properties_managed" && v > 100000) continue
      claims.push({ claim_type: p.type, claim_value: v, claim_text: sentenceAround(m.index), source_url: url })
      if (claims.filter((c) => c.claim_type === p.type).length >= 3) break
    }
  }
  return claims
}

function extractPhone(text: string): string | null {
  const m = /(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/.exec(text)
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : null
}

function extractLinkedIn(html: string): string | null {
  const m = /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/[A-Za-z0-9._-]+/i.exec(html)
  return m ? m[0] : null
}

function extractMetaDescription(html: string): string | null {
  const m =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{20,400})["']/i.exec(html) ??
    /<meta[^>]+content=["']([^"']{20,400})["'][^>]+name=["']description["']/i.exec(html)
  return m ? m[1].trim() : null
}

/**
 * Name + title pairs from a team page.
 *
 * Deliberately conservative: only accepts a capitalised two-or-three word name
 * adjacent to a recognised leadership title. Loose matching on these pages
 * produces "Contact Us, President" rows, and a wrong person is worse than none.
 */
const TITLE_RE =
  /\b(President|CEO|Chief Executive Officer|COO|CFO|Chief Operating Officer|Chief Financial Officer|Owner|Founder|Principal|Partner|Managing Director|Vice President|VP|Director of (?:Operations|Facilities|Property Management|Real Estate)|General Manager|Property Manager|Facilities Manager|Portfolio Manager)\b/

function extractPeople(text: string): Array<{ full_name: string; title: string }> {
  const out: Array<{ full_name: string; title: string }> = []
  const seen = new Set<string>()
  const nameThenTitle =
    /\b([A-Z][a-z]{1,15}(?:\s+[A-Z]\.)?\s+[A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)\s*[,–—|-]\s*([A-Za-z ]{3,60})/g

  let m: RegExpExecArray | null
  while ((m = nameThenTitle.exec(text)) !== null && out.length < 25) {
    const name = m[1].trim()
    const title = m[2].trim()
    if (!TITLE_RE.test(title)) continue
    if (/\b(Inc|LLC|Company|Group|Properties|Real Estate)\b/.test(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ full_name: name, title: title.slice(0, 80) })
  }
  return out
}

/* ------------------------------------------------------------------ adapter */

export const websiteEnrichmentAdapter: SourceAdapter = {
  slug: SOURCE_SLUG,
  name: "Website enrichment — portfolio claims, contacts, profile",
  sourceType: "web_research",
  supportedMarkets: ["denver", "colorado_springs", "fort_collins"],

  async run(ctx: RunContext): Promise<AdapterResult> {
    const result = { ...emptyResult(), metadata: {} as Record<string, unknown> }

    // Seeded accounts first: their websites are hand-checked, so a poor yield
    // here means the extractor is wrong rather than the data being absent.
    const verifiedOnly = process.env.WEB_ENRICH_ALL !== "1"
    let q = ctx.supabase
      .from("accounts")
      .select("id,name,website,phone,linkedin_url,description,city")
      .not("website", "is", null)
      .neq("website", "")
    if (verifiedOnly) q = q.eq("is_verified", true)
    const { data: accounts, error } = await q.limit(ctx.limit ?? 500)
    if (error) throw new Error(`load accounts: ${error.message}`)

    ctx.log(`${accounts?.length ?? 0} accounts with a website${verifiedOnly ? " (verified only)" : ""}`)

    let sitesOk = 0
    let sitesBlocked = 0
    let sitesFailed = 0
    let claimsFound = 0
    let peopleFound = 0
    let phonesFound = 0
    let linkedinFound = 0
    const robotsCache = new Map<string, Robots>()

    for (const acct of accounts ?? []) {
      result.seen += 1
      const raw = String(acct.website).trim()
      const origin = raw.startsWith("http") ? raw.replace(/\/+$/, "") : `https://${raw.replace(/\/+$/, "")}`

      let host: string
      try { host = new URL(origin).origin } catch { result.skipped += 1; continue }

      let robots = robotsCache.get(host)
      if (!robots) { robots = await fetchRobots(host); robotsCache.set(host, robots) }
      if (!robots.allowed) {
        ctx.log(`  robots.txt disallows all: ${host}`)
        sitesBlocked += 1; result.skipped += 1; continue
      }

      const claims: Claim[] = []
      const people: Array<{ full_name: string; title: string }> = []
      let phone: string | null = null
      let linkedin: string | null = null
      let description: string | null = null
      let pagesRead = 0
      let abandoned = false

      for (const path of CANDIDATE_PATHS) {
        if (pagesRead >= MAX_PAGES_PER_DOMAIN || abandoned) break
        if (!robotsAllows(robots, path)) continue

        try {
          const res = await fetchWithTimeout(`${host}${path}`, PAGE_TIMEOUT_MS)
          if (res.status === 403 || res.status === 429) {
            ctx.log(`  ${res.status} — abandoning ${host}`)
            abandoned = true; sitesBlocked += 1; break
          }
          if (!res.ok) { await sleep(PER_HOST_DELAY_MS); continue }
          const ctype = res.headers.get("content-type") ?? ""
          if (!ctype.includes("html")) { await sleep(PER_HOST_DELAY_MS); continue }

          const html = (await res.text()).slice(0, 400_000)
          const text = stripHtml(html)
          pagesRead += 1

          claims.push(...extractClaims(text, `${host}${path}`))
          if (!phone) phone = extractPhone(text)
          if (!linkedin) linkedin = extractLinkedIn(html)
          if (!description) description = extractMetaDescription(html)
          if (/team|leadership|people|about|management/.test(path)) people.push(...extractPeople(text))
        } catch {
          // Timeout or DNS failure on one path should not kill the domain.
        }
        await sleep(PER_HOST_DELAY_MS)
      }

      if (pagesRead === 0) { sitesFailed += 1; result.skipped += 1; continue }
      sitesOk += 1

      if (ctx.dryRun) {
        ctx.log(`  [dry] ${acct.name}: ${pagesRead}p ${claims.length}claims ${people.length}people`)
        continue
      }

      // Persist claims with provenance intact.
      const seenClaim = new Set<string>()
      for (const c of claims) {
        const key = `${c.claim_type}|${c.claim_value}`
        if (seenClaim.has(key)) continue
        seenClaim.add(key)
        const { error: cErr } = await ctx.supabase.from("account_claims").insert({
          account_id: acct.id, ...c, confidence: 0.7, is_verified: false,
        })
        if (!cErr) claimsFound += 1
      }

      const patch: Record<string, unknown> = {}
      if (phone && !acct.phone) { patch.phone = phone; phonesFound += 1 }
      if (linkedin && !acct.linkedin_url) { patch.linkedin_url = linkedin; linkedinFound += 1 }
      if (description && !acct.description) patch.description = description.slice(0, 1000)

      // Portfolio figures are deliberately NOT written onto the account.
      //
      // The first run proved why: taking the largest claim gave Gensler
      // 1,250,000,000 sqft from "we touch over 1.25 billion square feet" (a
      // global design footprint, not managed property), Confluent 37.5M from a
      // sentence the stripper had truncated mid-number, and Mortenson 8M from
      // "20+ YEARS OF INVESTING". Picking the maximum actively selects for the
      // worst extraction, and portfolio size is the heaviest term in the score.
      //
      // Claims are kept as research leads with their raw sentence and URL.
      // Promoting one to the account is a human decision, made through
      // import-research.ts, which marks it verified.
      //
      // year_founded is safe to write: it is a bounded 4-digit value, validated
      // against 1850-2026, and carries no scoring weight.
      const best = (t: string) =>
        claims.filter((c) => c.claim_type === t).map((c) => c.claim_value ?? 0).sort((a, b) => b - a)[0]
      const founded = best("year_founded")
      if (founded) patch.year_founded = Math.round(founded)

      if (Object.keys(patch).length) {
        const { error: uErr } = await ctx.supabase.from("accounts").update(patch).eq("id", acct.id)
        if (uErr) result.errors.push(`${acct.name}: ${uErr.message}`)
        else result.updated += 1
      }

      for (const p of people.slice(0, 15)) {
        const { error: pErr } = await ctx.supabase.from("people").insert({
          account_id: acct.id,
          full_name: p.full_name,
          title: p.title,
          role_category: /president|ceo|owner|founder|principal|partner|chief/i.test(p.title) ? "executive" : "operations",
          is_decision_maker: /president|ceo|owner|founder|principal|chief/i.test(p.title),
          primary_source_slug: SOURCE_SLUG,
          source_url: host,
          confidence: 0.6,
        })
        if (!pErr) peopleFound += 1
      }

      ctx.log(`  ${acct.name}: ${pagesRead} pages, ${claims.length} claims, ${people.length} people`)
    }

    result.metadata = {
      sites_attempted: result.seen,
      sites_read: sitesOk,
      sites_blocked_by_robots_or_status: sitesBlocked,
      sites_unreachable: sitesFailed,
      claims_stored: claimsFound,
      people_found: peopleFound,
      phones_found: phonesFound,
      linkedin_found: linkedinFound,
      verified_only: verifiedOnly,
    }
    return result
  },
}
