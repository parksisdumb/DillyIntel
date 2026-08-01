import Link from "next/link"
import { Button } from "@/components/ui/button"

export default function LandingPage() {
  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-6">
      {/* A single cool wash off the top edge. Enough to keep the ground from
          reading as flat black; not enough to become decoration. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-105 bg-[radial-gradient(60%_100%_at_50%_0%,rgba(0,212,126,0.10),transparent_70%)]"
      />

      <div className="relative flex flex-col items-center text-center">
        <div className="mb-8 flex items-center gap-2.5">
          <span className="size-2 rounded-full bg-primary shadow-[0_0_12px_rgba(0,212,126,0.7)]" />
          <span className="font-data text-[11px] uppercase tracking-[0.22em] text-muted-foreground">
            Denver Metro
          </span>
        </div>

        <h1 className="text-5xl font-semibold tracking-tight sm:text-6xl">
          Dilly<span className="text-primary">Intel</span>
        </h1>

        <p className="mt-5 max-w-md text-balance text-lg text-muted-foreground">
          Market intelligence for commercial contractors.
        </p>

        <Button asChild size="lg" className="mt-10 px-7">
          <Link href="/login">Sign in</Link>
        </Button>
      </div>
    </main>
  )
}
