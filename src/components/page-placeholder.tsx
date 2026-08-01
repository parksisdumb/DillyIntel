import { Badge } from "@/components/ui/badge"

type PagePlaceholderProps = {
  title: string
  description: string
  phase: number
}

/**
 * Standard shell-era page. Exists so the sidebar has somewhere real to navigate
 * and so it is obvious at a glance which surfaces are still unbuilt.
 */
export function PagePlaceholder({
  title,
  description,
  phase,
}: PagePlaceholderProps) {
  return (
    <div className="px-6 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <Badge
          variant="outline"
          className="font-data border-border text-[10px] uppercase tracking-wider text-muted-foreground"
        >
          Coming in Phase {phase}
        </Badge>
      </div>

      <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
        {description}
      </p>

      <div className="mt-6 rounded-lg border border-dashed border-border bg-surface-1/40 px-6 py-16 text-center">
        <p className="text-sm text-muted-foreground">
          Nothing here yet — the shell is wired, the data is not.
        </p>
      </div>
    </div>
  )
}
