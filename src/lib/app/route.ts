import { useSyncExternalStore } from 'react'

export type AppRoute = 'home' | 'admin' | 'ui-preview'

/**
 * Admin and UI preview routes work on static hosting without server rewrites. Everything else
 * is the customer app.
 */
export function parseAppRoute(location: { hash?: string; pathname?: string }): AppRoute {
  const hash = (location.hash ?? '').replace(/^#/, '')
  if (/^\/?ui-preview(?:[/?].*)?$/i.test(hash)) return 'ui-preview'
  if (/^\/?admin(?:[/?].*)?$/i.test(hash)) return 'admin'
  if (/^\/admin(?:\/.*)?$/i.test(location.pathname ?? '/')) return 'admin'
  return 'home'
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange)
  window.addEventListener('popstate', onChange)
  return () => {
    window.removeEventListener('hashchange', onChange)
    window.removeEventListener('popstate', onChange)
  }
}

const currentRoute = (): AppRoute => parseAppRoute(window.location)

export function useAppRoute(): AppRoute {
  return useSyncExternalStore(subscribe, currentRoute, () => 'home')
}
