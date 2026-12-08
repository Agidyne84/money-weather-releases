import { useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

const CONTAINER_SELECTOR = '[data-scroll-container]'
const RELOAD_SCROLL_KEY = 'mw:restore-scroll'
const positions = new Map<string, { window: number; container: number }>()

function getContainer(): HTMLElement | null {
  return document.querySelector<HTMLElement>(CONTAINER_SELECTOR)
}

/**
 * Call immediately before a `window.location.reload()` to preserve the
 * user's scroll position across the reload. Used by background auto-sync,
 * which reloads the webview after pulling new cloud data.
 */
export function stashScrollForReload(): void {
  try {
    sessionStorage.setItem(
      RELOAD_SCROLL_KEY,
      JSON.stringify({
        hash: window.location.hash,
        window: window.scrollY,
        container: getContainer()?.scrollTop ?? 0,
      }),
    )
  } catch {
    // sessionStorage unavailable — reload without restoring
  }
}

function takeReloadScroll(): { window: number; container: number } | null {
  try {
    const raw = sessionStorage.getItem(RELOAD_SCROLL_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.hash !== window.location.hash) {
      sessionStorage.removeItem(RELOAD_SCROLL_KEY) // stale — different route
      return null
    }
    if (typeof parsed.window !== 'number' || typeof parsed.container !== 'number') return null
    return parsed
  } catch {
    return null
  }
}

function clearReloadScroll(): void {
  try {
    sessionStorage.removeItem(RELOAD_SCROLL_KEY)
  } catch {
    // ignore
  }
}

/**
 * Per-location scroll memory. PUSH/REPLACE navigations start at the top;
 * POP (back/forward) restores the position the page was last scrolled to.
 * Handles both the window scroll (desktop) and the inner scroll container
 * used by the mobile layout.
 */
const ScrollRestoration: React.FC = () => {
  const location = useLocation()
  const navType = useNavigationType()
  const currentKey = useRef(location.key)

  // Continuously record the scroll position under the current location key.
  useEffect(() => {
    const save = () => {
      positions.set(currentKey.current, {
        window: window.scrollY,
        container: getContainer()?.scrollTop ?? 0,
      })
    }
    window.addEventListener('scroll', save, { passive: true })
    const container = getContainer()
    container?.addEventListener('scroll', save, { passive: true })
    return () => {
      window.removeEventListener('scroll', save)
      container?.removeEventListener('scroll', save)
    }
  }, [location.key])

  // On navigation, restore the saved position (POP) or reset to top.
  useEffect(() => {
    currentKey.current = location.key
    const saved = positions.get(location.key)

    // A reload triggered by background auto-sync stashed the pre-reload
    // position — restore it instead of landing at the top. Pages load their
    // data asynchronously, so the scroll container's height grows after
    // mount; keep applying the position each frame until it sticks (or ~2s).
    const stash = takeReloadScroll()
    if (stash) {
      let cancelled = false
      let frames = 0
      const apply = () => {
        if (cancelled) return
        window.scrollTo(0, stash.window)
        const container = getContainer()
        if (container) container.scrollTop = stash.container
        const done =
          Math.abs(window.scrollY - stash.window) < 2 &&
          (!container || Math.abs(container.scrollTop - stash.container) < 2)
        if (done || ++frames >= 120) {
          clearReloadScroll()
          return
        }
        requestAnimationFrame(apply)
      }
      requestAnimationFrame(apply)
      return () => {
        cancelled = true
      }
    }

    const frame = requestAnimationFrame(() => {
      setTimeout(() => {
        const container = getContainer()
        if (navType === 'POP' && saved) {
          window.scrollTo(0, saved.window)
          if (container) container.scrollTop = saved.container
        } else {
          window.scrollTo(0, 0)
          if (container) container.scrollTop = 0
        }
      }, 0)
    })
    return () => cancelAnimationFrame(frame)
  }, [location.key, navType])

  return null
}

export default ScrollRestoration
