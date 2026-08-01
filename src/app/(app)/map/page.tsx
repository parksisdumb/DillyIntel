import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "Map" }

export default function MapPage() {
  return (
    <PagePlaceholder
      title="Map"
      phase={5}
      description="Spatial view of accounts, properties and signal footprints — hail swaths against the portfolios they landed on."
    />
  )
}
