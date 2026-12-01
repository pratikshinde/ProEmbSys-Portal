import { redirect } from 'next/navigation'
import { auth } from '@/lib/auth'
import App from '@/components/portal-main'

export default async function Home({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  // Operators have no use for the marketing site / customer tools — send them
  // straight to their work queue.
  const session = await auth()
  if (session?.user?.role === 'OPERATOR') redirect('/production')

  // The switcher's sections live at /?page=<key>. Resolve that here, not only in
  // a client effect, so a nav link shows the right section even before the
  // client bundle has loaded.
  const { page } = await searchParams
  const requested = Array.isArray(page) ? page[0] : page
  // "panel" moved out of the switcher into the real, auth-gated /panelization route.
  if (requested === 'panel') redirect('/panelization')

  return <App initialPage={requested} />
}
