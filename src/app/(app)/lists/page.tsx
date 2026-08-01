import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "Lists" }

export default function ListsPage() {
  return (
    <PagePlaceholder
      title="Lists"
      phase={5}
      description="Saved segments and working sets — the accounts a rep has claimed, and what happens to them next."
    />
  )
}
