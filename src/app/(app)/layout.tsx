import { AppSidebar } from "@/components/app-sidebar"
import { AppTopbar } from "@/components/app-topbar"

/**
 * Authenticated app shell.
 *
 * `(app)` is a route group — it adds no URL segment, so these pages live at
 * /overview, /accounts, and so on. src/middleware.ts is what actually enforces
 * auth; this layout only draws the chrome.
 */
export default function AppLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="flex h-dvh overflow-hidden">
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <AppTopbar />
        <main className="flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  )
}
