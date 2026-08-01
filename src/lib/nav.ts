import {
  Activity,
  Building2,
  LayoutDashboard,
  List,
  Map,
  MapPin,
  Users,
  type LucideIcon,
} from "lucide-react"

export type NavItem = {
  href: string
  label: string
  icon: LucideIcon
  /** Phase this page gets its real implementation. null = shipped. */
  phase: number | null
}

/**
 * Single source of truth for the sidebar. Every entry must resolve to a real
 * route — a nav item pointing at a non-existent page is a 404 the user finds
 * before we do.
 */
export const NAV_ITEMS: NavItem[] = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, phase: 4 },
  { href: "/accounts", label: "Accounts", icon: Building2, phase: 3 },
  { href: "/people", label: "People", icon: Users, phase: 3 },
  { href: "/signals", label: "Signals", icon: Activity, phase: 4 },
  { href: "/properties", label: "Properties", icon: MapPin, phase: 3 },
  { href: "/map", label: "Map", icon: Map, phase: 5 },
  { href: "/lists", label: "Lists", icon: List, phase: 5 },
]
