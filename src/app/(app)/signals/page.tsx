import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "Signals" }

export default function SignalsPage() {
  return (
    <PagePlaceholder
      title="Signals"
      phase={4}
      description="Events that create timing — hail, permits, bid opportunities, ownership changes — linked back to the accounts they affect."
    />
  )
}
