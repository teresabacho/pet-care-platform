/**
 * Where the API lives. Set at build time with VITE_API_URL:
 *   dev (default)  http://localhost:3000
 *   VPS            /api  (same origin; Caddy strips the prefix, see deploy/Caddyfile)
 * Socket.IO namespaces (/tracking, /chat) follow the same base: the namespace goes after the
 * origin, the prefix goes into the engine path (`<prefix>/socket.io`).
 */
const DEFAULT_API_URL = 'http://localhost:3000'

export const API_URL: string = (import.meta.env.VITE_API_URL || DEFAULT_API_URL).replace(/\/+$/, '')

export interface SocketTarget {
  /** Origin + namespace, e.g. https://host/tracking */
  url: string
  /** Engine.IO path, e.g. /api/socket.io */
  path: string
}

export function socketTarget(namespace: string, apiUrl: string = API_URL, pageOrigin?: string): SocketTarget {
  const origin = pageOrigin ?? (typeof window === 'undefined' ? 'http://localhost' : window.location.origin)
  const base = new URL(apiUrl || '/', origin)
  const prefix = base.pathname.replace(/\/+$/, '')
  const ns = namespace.startsWith('/') ? namespace : `/${namespace}`
  return { url: `${base.origin}${ns}`, path: `${prefix}/socket.io` }
}

/**
 * Address the Traccar Client app on a phone sends points to (osmand over HTTPS, routed by Caddy).
 * VITE_OSMAND_URL overrides it; by default it is <site origin>/osmand.
 */
export function osmandServerUrl(): string {
  const configured = import.meta.env.VITE_OSMAND_URL
  if (configured) return configured
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  return `${origin}/osmand`
}
