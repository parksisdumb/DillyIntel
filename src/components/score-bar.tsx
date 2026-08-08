"use client"

import { SCORE_PARTS } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Rows arrive from the API as untyped JSON; values are coerced at read time. */
type ScoreRow = Record<string, unknown>

/**
 * The five score components as one stacked bar.
 *
 * Each segment keeps a fixed hue and a fixed slot in the order, so a rep can
 * read "this account scores on portfolio, not permits" from the shape alone
 * without consulting a legend on every row.
 *
 * A 2px surface-colored gap separates segments so adjacent fills stay legible
 * against each other on a dark ground.
 */
export function ScoreBar({
  row,
  width = 120,
  height = 8,
  showTotal = false,
  className,
}: {
  row: ScoreRow
  width?: number
  height?: number
  showTotal?: boolean
  className?: string
}) {
  const total = SCORE_PARTS.reduce((s, p) => s + Number(row[p.key] ?? 0), 0)

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div
        className="flex overflow-hidden rounded-[2px] bg-[var(--surface-2)]"
        style={{ width, height }}
        role="img"
        aria-label={`Score ${Math.round(total)} of 100: ${SCORE_PARTS.map(
          (p) => `${p.label} ${Math.round(Number(row[p.key] ?? 0))}`,
        ).join(", ")}`}
      >
        {SCORE_PARTS.map((p) => {
          const v = Number(row[p.key] ?? 0)
          if (v <= 0) return null
          return (
            <div
              key={p.key}
              style={{
                width: `${v}%`,
                backgroundColor: `var(${p.varName})`,
                marginRight: 2,
              }}
              title={`${p.label}: ${Math.round(v)} / ${p.max}`}
            />
          )
        })}
      </div>
      {showTotal && (
        <span className="font-data text-xs text-muted-foreground tabular-nums">
          {Math.round(total)}
        </span>
      )}
    </div>
  )
}

/** Expanded breakdown for the detail panel — one row per component. */
export function ScoreBreakdown({ row }: { row: ScoreRow }) {
  const total = SCORE_PARTS.reduce((s, p) => s + Number(row[p.key] ?? 0), 0)
  return (
    <div className="space-y-2">
      <div className="flex items-baseline gap-2">
        <span className="font-data text-3xl font-semibold tabular-nums">{Math.round(total)}</span>
        <span className="text-sm text-muted-foreground">/ 100 priority</span>
      </div>
      <div className="space-y-1.5">
        {SCORE_PARTS.map((p) => {
          const v = Number(row[p.key] ?? 0)
          const pct = (v / p.max) * 100
          return (
            <div key={p.key} className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-xs text-muted-foreground">{p.label}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-[2px] bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-[2px]"
                  style={{ width: `${pct}%`, backgroundColor: `var(${p.varName})` }}
                />
              </div>
              <span className="font-data w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {Math.round(v)}/{p.max}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
