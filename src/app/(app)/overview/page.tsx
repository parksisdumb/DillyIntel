import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "Overview" }

export default function OverviewPage() {
  return (
    <PagePlaceholder
      title="Overview"
      phase={4}
      description="Market health at a glance — active signals, account coverage, and what changed since you last looked."
    />
  )
}
