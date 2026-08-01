"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Bell, Search } from "lucide-react"
import { NAV_ITEMS } from "@/lib/nav"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"

export function AppTopbar() {
  const router = useRouter()
  const [commandOpen, setCommandOpen] = useState(false)

  // Cmd+K / Ctrl+K opens the command palette.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        setCommandOpen((open) => !open)
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-background px-4">
        {/* Current market */}
        <div className="flex items-center gap-2">
          <span className="size-1.5 rounded-full bg-success" aria-hidden />
          <span className="font-data text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
            Denver Metro
          </span>
        </div>

        <Separator orientation="vertical" className="h-5" />

        {/* Search trigger */}
        <button
          type="button"
          onClick={() => setCommandOpen(true)}
          className="flex h-9 flex-1 items-center gap-2 rounded-md border border-border bg-surface-1 px-3 text-sm text-muted-foreground transition-colors hover:bg-surface-2 md:max-w-sm"
        >
          <Search className="size-4 shrink-0" aria-hidden />
          <span>Search…</span>
          <kbd className="font-data ml-auto hidden rounded border border-border px-1.5 py-0.5 text-[10px] md:inline">
            ⌘K
          </kbd>
        </button>

        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-9"
            aria-label="Notifications"
          >
            <Bell className="size-4" aria-hidden />
          </Button>
        </div>
      </header>

      <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
        <CommandInput placeholder="Jump to…" />
        <CommandList>
          <CommandEmpty>No results.</CommandEmpty>
          <CommandGroup heading="Navigation">
            {NAV_ITEMS.map((item) => (
              <CommandItem
                key={item.href}
                value={item.label}
                onSelect={() => {
                  setCommandOpen(false)
                  router.push(item.href)
                }}
              >
                <item.icon className="size-4" aria-hidden />
                {item.label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  )
}
