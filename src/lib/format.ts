/** Display helpers. Numbers in this product are scan targets, not prose. */

export function compactNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—"
  if (n === 0) return "0"
  if (Math.abs(n) >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(0)}K`
  return n.toLocaleString("en-US")
}

export function fullNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—"
  return Math.round(n).toLocaleString("en-US")
}

export function money(n: number | null | undefined): string {
  if (n === null || n === undefined || n === 0) return "—"
  return `$${compactNum(n)}`
}

export function sqft(n: number | null | undefined): string {
  if (!n) return "—"
  return `${compactNum(n)} sf`
}

/** Compact ISO date for the signal feed. */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  return d.toISOString().slice(0, 10)
}

export function relativeDays(iso: string | null | undefined): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
  if (days < 0) return "future"
  if (days === 0) return "today"
  if (days === 1) return "1d"
  if (days < 30) return `${days}d`
  if (days < 365) return `${Math.floor(days / 30)}mo`
  return `${Math.floor(days / 365)}y`
}

/** account_type -> human label. */
export const TYPE_LABELS: Record<string, string> = {
  property_manager: "Property Mgr",
  multifamily_manager: "Multifamily",
  institutional_owner: "Institutional",
  hoa_manager: "HOA Mgr",
  facility_manager: "Facilities",
  healthcare_system: "Healthcare",
  education: "Education",
  general_contractor: "GC",
  developer: "Developer",
  private_owner: "Private Owner",
  hospitality_group: "Hospitality",
  restaurant_group: "Restaurant",
  architect: "Architect",
  engineer: "Engineer",
  insurance_broker: "Insurance",
  government: "Government",
  other: "Other",
}

export function typeLabel(t: string | null | undefined): string {
  if (!t) return "Unknown"
  return TYPE_LABELS[t] ?? t.replace(/_/g, " ")
}

/**
 * The five score components, in a fixed order with fixed colors.
 *
 * Order and color never change with the data — a component keeps its hue
 * whether or not it scored, so the stacked bar reads the same across rows.
 */
export const SCORE_PARTS = [
  { key: "score_portfolio", label: "Portfolio", max: 35, varName: "--chart-1" },
  { key: "score_permit_activity", label: "Permits", max: 25, varName: "--chart-2" },
  { key: "score_type_fit", label: "Type fit", max: 20, varName: "--chart-3" },
  { key: "score_frequency", label: "Frequency", max: 10, varName: "--chart-4" },
  { key: "score_reachability", label: "Reachability", max: 10, varName: "--chart-5" },
] as const

export const MARKET_LABELS: Record<string, string> = {
  denver: "Denver Metro",
  colorado_springs: "Colorado Springs",
  fort_collins: "Fort Collins / NoCo",
}

export function marketLabel(slug: string | null | undefined): string {
  if (!slug) return "—"
  return MARKET_LABELS[slug] ?? slug
}
