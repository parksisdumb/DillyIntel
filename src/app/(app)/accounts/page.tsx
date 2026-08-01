import type { Metadata } from "next"
import { PagePlaceholder } from "@/components/page-placeholder"

export const metadata: Metadata = { title: "Accounts" }

export default function AccountsPage() {
  return (
    <PagePlaceholder
      title="Accounts"
      phase={3}
      description="The primary object. Property managers, GCs, institutional owners and developers in the market, ranked by priority score."
    />
  )
}
