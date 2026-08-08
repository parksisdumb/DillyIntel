"use client"

import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useTransition } from "react"
import { AlertTriangle, ArrowUpRight, CircleDot } from "lucide-react"
import { ScoreBar } from "@/components/score-bar"
import { compactNum, fullNum, money, shortDate, typeLabel, relativeDays } from "@/lib/format"
import type { OverviewPayload } from "@/lib/api/overview-data"
import { cn } from "@/lib/utils"

const MARKETS = [
  { slug: "all", label: "All Front Range" },
  { slug: "denver", label: "Denver Metro" },
  { slug: "colorado_springs", label: "Colorado Springs" },
  { slug: "fort_collins", label: "Fort Collins / NoCo" },
]

/**
 * Presentational. The server component fetches, so there is no client waterfall
 * and no skeleton on first paint.
 *
 * Switching markets pushes a search param and lets the server re-render.
 * useTransition keeps the current numbers on screen while that happens — the
 * panel dims rather than blanking, so the page never collapses and reflows.
 */
export function OverviewView({ data, market }: { data: OverviewPayload; market: string }) {
  const router = useRouter()
  const params = useSearchParams()
  const [pending, startTransition] = useTransition()

  const setMarket = (slug: string) => {
    const next = new URLSearchParams(params.toString())
    if (slug === "all") next.delete("market")
    else next.set("market", slug)
    startTransition(() => router.push(`/overview?${next.toString()}`))
  }

  return (
    <div className={cn("flex flex-col gap-4 p-4 transition-opacity", pending && "opacity-60")}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="text-sm text-muted-foreground">
            {data.marketLabel} · commercial roofing intelligence
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border bg-[var(--surface-1)] p-1">
          {MARKETS.map((m) => (
            <button
              key={m.slug}
              onClick={() => setMarket(m.slug)}
              className={cn(
                "rounded px-2.5 py-1 text-xs transition-colors",
                market === m.slug
                  ? "bg-primary font-medium text-primary-foreground"
                  : "text-muted-foreground hover:bg-[var(--surface-2)] hover:text-foreground",
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Accounts" value={data.kpis.accounts} />
        <Kpi
          label="With Portfolio"
          value={data.kpis.accountsWithPortfolio}
          sub={`${Math.round((data.kpis.accountsWithPortfolio / Math.max(1, data.kpis.accounts)) * 100)}% of accounts`}
        />
        <Kpi label="Properties Tracked" value={data.kpis.properties} />
        <Kpi label="Sqft Under Mgmt" value={data.kpis.sqft} isSqft />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <section className="rounded-lg border border-border bg-[var(--surface-1)] xl:col-span-2">
          <PanelHeader title="Priority Accounts" sub="Top 25 by score" />
          {!data.topAccounts.length ? (
            <Empty
              title="No accounts in this market"
              detail="Ingestion has not reached this market yet — see Data Coverage."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="w-8 px-3 py-2 text-left font-medium">#</th>
                    <th className="px-3 py-2 text-left font-medium">Account</th>
                    <th className="px-3 py-2 text-right font-medium">Props</th>
                    <th className="px-3 py-2 text-right font-medium">Sqft</th>
                    <th className="w-[150px] px-3 py-2 text-left font-medium">Score</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topAccounts.map((a, i) => {
                    const addr = [a.address, a.city].filter(Boolean).join(", ")
                    return (
                      <tr
                        key={String(a.id)}
                        className="group border-b border-border/50 last:border-0 hover:bg-[var(--surface-2)]"
                      >
                        <td className="px-3 py-2 font-data text-xs tabular-nums text-muted-foreground">{i + 1}</td>
                        <td className="px-3 py-2">
                          <Link href={`/accounts?account=${a.id}`} className="block">
                            <div className="flex items-center gap-1.5">
                              <span className="max-w-[260px] truncate font-medium">{String(a.name)}</span>
                              {a.is_verified ? (
                                <span title="Human-verified" className="size-1.5 rounded-full bg-primary" />
                              ) : null}
                              <ArrowUpRight className="size-3 opacity-0 transition-opacity group-hover:opacity-60" />
                            </div>
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <span className="rounded bg-[var(--surface-2)] px-1.5 py-px">
                                {typeLabel(a.account_type as string)}
                              </span>
                              {addr ? (
                                <span className="max-w-[280px] truncate">{addr}</span>
                              ) : (
                                <span className="text-warning">no street address</span>
                              )}
                            </div>
                          </Link>
                        </td>
                        <td className="px-3 py-2 text-right font-data tabular-nums">
                          {fullNum(a.properties_managed_count as number)}
                        </td>
                        <td className="px-3 py-2 text-right font-data tabular-nums text-muted-foreground">
                          {(a.sqft_managed as number) ? compactNum(a.sqft_managed as number) : "—"}
                        </td>
                        <td className="px-3 py-2">
                          <ScoreBar row={a} showTotal />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="flex flex-col gap-4">
          <section className="rounded-lg border border-border bg-[var(--surface-1)]">
            <PanelHeader title="Account Composition" sub="by type" />
            <Composition rows={data.composition} />
          </section>

          <section className="rounded-lg border border-border bg-[var(--surface-1)]">
            <PanelHeader title="Data Coverage" sub="what we have, and what we don't" />
            <Coverage rows={data.coverage} />
          </section>

          <section className="rounded-lg border border-border bg-[var(--surface-1)]">
            <PanelHeader title="Data Completeness" sub="how much we know per account" />
            <Completeness rows={data.completeness} />
          </section>
        </div>
      </div>

      <section className="rounded-lg border border-border bg-[var(--surface-1)]">
        <PanelHeader
          title="Recent Signals"
          sub={`${fullNum(data.signalTotals.count)} permits · ${money(data.signalTotals.value)} · last 12 months`}
        />
        {!data.signals.length ? (
          <Empty
            title="No permit signals in this market"
            detail="Permit data is Denver-only. Colorado Springs and Fort Collins have no published permit feed with work descriptions."
          />
        ) : (
          <div className="max-h-[320px] overflow-y-auto">
            {data.signals.map((s) => {
              const meta = (s.metadata ?? {}) as Record<string, unknown>
              return (
                <div
                  key={String(s.id)}
                  className="flex items-center gap-3 border-b border-border/50 px-3 py-1.5 text-sm last:border-0 hover:bg-[var(--surface-2)]"
                >
                  <CircleDot className="size-3 shrink-0 text-primary" />
                  <span className="shrink-0 font-data text-xs tabular-nums text-muted-foreground">
                    {shortDate(s.occurred_at as string)}
                  </span>
                  <span className="w-10 shrink-0 font-data text-xs tabular-nums text-muted-foreground/60">
                    {relativeDays(s.occurred_at as string)}
                  </span>
                  <span className="flex-1 truncate">{String(s.title)}</span>
                  {meta.contractor_name ? (
                    <span className="hidden max-w-[200px] truncate text-xs text-muted-foreground md:block">
                      {String(meta.contractor_name)}
                    </span>
                  ) : null}
                  <span className="shrink-0 font-data text-xs tabular-nums text-primary">
                    {money(s.estimated_value as number)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}

/* ------------------------------------------------------------------ */

function PanelHeader({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border px-3 py-2">
      <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
      {sub ? <span className="font-data text-xs text-muted-foreground">{sub}</span> : null}
    </div>
  )
}

function Kpi({ label, value, sub, isSqft }: { label: string; value: number; sub?: string; isSqft?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-[var(--surface-1)] px-4 py-3">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-data text-2xl font-semibold tabular-nums">
        {isSqft ? compactNum(value) : fullNum(value)}
        {isSqft ? <span className="ml-1 text-sm font-normal text-muted-foreground">sf</span> : null}
      </div>
      {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  )
}

function Composition({ rows }: { rows: OverviewPayload["composition"] }) {
  if (!rows.length) return <Empty title="Nothing to break down" detail="No accounts in this market." />
  const max = Math.max(...rows.map((r) => r.n), 1)
  return (
    <div className="space-y-1 p-3">
      {rows.slice(0, 10).map((r) => (
        <Link
          key={r.account_type}
          href={`/accounts?type=${r.account_type}`}
          className="flex items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-[var(--surface-2)]"
        >
          <span className="w-24 shrink-0 truncate text-muted-foreground">{typeLabel(r.account_type)}</span>
          <div className="h-3 flex-1 overflow-hidden rounded-[2px] bg-[var(--surface-2)]">
            <div className="h-full bg-[var(--chart-1)]" style={{ width: `${(r.n / max) * 100}%` }} />
          </div>
          <span className="w-12 shrink-0 text-right font-data tabular-nums">{fullNum(r.n)}</span>
        </Link>
      ))}
    </div>
  )
}

function Coverage({ rows }: { rows: OverviewPayload["coverage"] }) {
  const live = rows.filter((r) => r.status === "live")
  const missing = rows.filter((r) => r.status !== "live")
  return (
    <div className="space-y-2 p-3">
      {live.map((r) => (
        <div key={r.county} className="flex items-center gap-2 text-xs">
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
          <span className="w-20 shrink-0 truncate">{r.county}</span>
          <span className="flex-1 text-right font-data tabular-nums text-muted-foreground">
            {fullNum(r.properties)}
          </span>
          <span className="w-20 shrink-0 text-right font-data tabular-nums text-muted-foreground/70">
            {r.properties ? `${Math.round((r.linked / r.properties) * 100)}% linked` : "—"}
          </span>
        </div>
      ))}
      {missing.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-border pt-2">
          {missing.map((r) => (
            <div key={r.county} className="flex items-start gap-2 text-xs">
              <AlertTriangle className="mt-px size-3 shrink-0 text-warning" />
              <div>
                <span className="text-warning">{r.county} County — not yet available</span>
                {r.note ? <div className="text-muted-foreground/70">{r.note}</div> : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Completeness({ rows }: { rows: OverviewPayload["completeness"] }) {
  if (!rows.length) return <Empty title="No accounts scored" detail="Run recompute-scores." />
  const max = Math.max(...rows.map((r) => r.n), 1)
  return (
    <div className="space-y-1 p-3">
      {rows.map((r) => (
        <div key={r.band} className="flex items-center gap-2 text-xs">
          <span className="w-14 shrink-0 font-data tabular-nums text-muted-foreground">{r.band}</span>
          <div className="h-3 flex-1 overflow-hidden rounded-[2px] bg-[var(--surface-2)]">
            <div className="h-full bg-[var(--chart-3)]" style={{ width: `${(r.n / max) * 100}%` }} />
          </div>
          <span className="w-12 shrink-0 text-right font-data tabular-nums">{fullNum(r.n)}</span>
        </div>
      ))}
    </div>
  )
}

/** Empty states say what is missing and why, never just a zero. */
function Empty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="px-4 py-8">
      <div className="text-sm font-medium">{title}</div>
      <div className="mt-1 max-w-md text-xs text-muted-foreground">{detail}</div>
    </div>
  )
}
