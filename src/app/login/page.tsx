import { Suspense } from "react"
import type { Metadata } from "next"
import Link from "next/link"
import { LoginForm } from "./login-form"

export const metadata: Metadata = {
  title: "Sign in",
}

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6">
      <Link
        href="/"
        className="mb-8 text-xl font-semibold tracking-tight transition-opacity hover:opacity-80"
      >
        Dilly<span className="text-primary">Intel</span>
      </Link>

      {/* useSearchParams() needs a Suspense boundary to prerender. */}
      <Suspense fallback={<div className="h-96 w-full max-w-sm" />}>
        <LoginForm />
      </Suspense>
    </main>
  )
}
