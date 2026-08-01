import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "People" }

export default function PeoplePage() {
  return (
    <PagePlaceholder
      title="People"
      phase={3}
      description="Named contacts at accounts — titles, roles, and who actually decides. Names and public profiles only, not a contact database."
    />
  )
}
