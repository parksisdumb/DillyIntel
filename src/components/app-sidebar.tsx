"use client"

import { useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ChevronsLeft, LogOut } from "lucide-react"
import { NAV_ITEMS } from "@/lib/nav"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export function AppSidebar() {
  const pathname = usePathname()
  const [collapsed, setCollapsed] = useState(false)

  return (
    <aside
      data-collapsed={collapsed}
      className={cn(
        "flex shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-200",
        collapsed ? "w-16" : "w-60",
      )}
    >
      {/* Wordmark */}
      <div className="flex h-14 items-center gap-2 px-4">
        <span className="size-2 shrink-0 rounded-full bg-primary shadow-[0_0_10px_rgba(0,212,126,0.7)]" />
        {!collapsed && (
          <span className="truncate text-sm font-semibold tracking-tight">
            Dilly<span className="text-primary">Intel</span>
          </span>
        )}
      </div>

      <Separator className="bg-sidebar-border" />

      {/* Nav */}
      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        {NAV_ITEMS.map((item) => {
          const active =
            pathname === item.href || pathname.startsWith(`${item.href}/`)
          const Icon = item.icon

          const link = (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                collapsed && "justify-center px-0",
                active
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              {!collapsed && <span className="truncate">{item.label}</span>}
              {/* Active marker is a bar, not color alone. */}
              {active && !collapsed && (
                <span className="ml-auto h-4 w-0.5 rounded-full bg-primary" />
              )}
            </Link>
          )

          return collapsed ? (
            <Tooltip key={item.href}>
              <TooltipTrigger asChild>{link}</TooltipTrigger>
              <TooltipContent side="right">{item.label}</TooltipContent>
            </Tooltip>
          ) : (
            link
          )
        })}
      </nav>

      <Separator className="bg-sidebar-border" />

      {/* Market selector */}
      <div className="p-2">
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex h-9 items-center justify-center rounded-md text-[11px] font-medium text-muted-foreground">
                DEN
              </div>
            </TooltipTrigger>
            <TooltipContent side="right">Denver Metro</TooltipContent>
          </Tooltip>
        ) : (
          <Select defaultValue="denver">
            <SelectTrigger className="w-full" aria-label="Market">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="denver">Denver Metro</SelectItem>
            </SelectContent>
          </Select>
        )}
      </div>

      <Separator className="bg-sidebar-border" />

      {/* User menu + collapse */}
      <div className="flex items-center gap-1 p-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className={cn(
                "h-9 flex-1 justify-start gap-2 px-2",
                collapsed && "justify-center px-0",
              )}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[10px] font-medium">
                —
              </span>
              {!collapsed && (
                <span className="truncate text-sm text-muted-foreground">
                  Not signed in
                </span>
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-48">
            <DropdownMenuLabel>Account</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled>
              <LogOut className="size-4" aria-hidden />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {!collapsed && (
          <Button
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            aria-label="Collapse sidebar"
            onClick={() => setCollapsed(true)}
          >
            <ChevronsLeft className="size-4" aria-hidden />
          </Button>
        )}
      </div>

      {collapsed && (
        <div className="p-2 pt-0">
          <Button
            variant="ghost"
            size="icon"
            className="size-9 w-full"
            aria-label="Expand sidebar"
            onClick={() => setCollapsed(false)}
          >
            <ChevronsLeft className="size-4 rotate-180" aria-hidden />
          </Button>
        </div>
      )}
    </aside>
  )
}
