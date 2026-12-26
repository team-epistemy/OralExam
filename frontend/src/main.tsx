import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SSEProvider } from './components/SSEProvider'
import { router } from './router'
import './index.css'

// Recover from a stale bundle after a deploy. Routes like the Concept Graph tab are
// code-split and loaded on demand; when a deploy rotates the hashed chunk filenames
// while a tab is still open, that on-demand import 404s and surfaces as a crash
// ("Importing a module script failed"). Vite fires `vite:preloadError` in that case
// — reload once to pick up the fresh index.html and current chunks. A short
// time-window guard means a genuinely missing chunk can never cause a reload loop,
// while a later deploy can still trigger a fresh recovery.
window.addEventListener('vite:preloadError', () => {
  const KEY = 'preloadErrorReloadAt'
  const last = Number(sessionStorage.getItem(KEY) || 0)
  if (Date.now() - last < 10_000) return // just reloaded — the chunk is really gone, don't loop
  sessionStorage.setItem(KEY, String(Date.now()))
  window.location.reload()
})

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Keep views fresh: treat data as immediately stale so navigating to a
      // tab/page (or refocusing the window) refetches, and any create/edit/
      // delete/update shows up promptly across views — not up to 30s later.
      // Mutations still invalidate their keys for instant same-view updates;
      // this is the cross-view safety net.
      staleTime: 0,
      refetchOnMount: 'always',
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SSEProvider>
        <RouterProvider router={router} />
      </SSEProvider>
    </QueryClientProvider>
  </StrictMode>,
)
