import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "Properties" }

export default function PropertiesPage() {
  return (
    <PagePlaceholder
      title="Properties"
      phase={3}
      description="Buildings as supporting evidence — square footage, age, and ownership that explain why an account is worth a call."
    />
  )
}
