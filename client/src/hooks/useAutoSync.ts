import { useEffect, useRef } from 'react'
import {
  getCloudSyncSettings,
  checkCloudSyncStatus,
  performSync,
} from '../services/syncEngine'
import { getSessionPassphrase, hasStoredPassphrase, unlockPassphraseFromSecureStorage } from '../services/securePassphrase'
import { isDirty } from '../services/dirtyTracker'
import { closeDatabase } from '../services/database/mobileDb'
import { stashScrollForReload } from '../components/ScrollRestoration'

const POLL_INTERVAL = 15000 // 15 seconds normal
const DIRTY_POLL_INTERVAL = 2000 // 2 seconds when local data is dirty
const BACKGROUND_POLL_INTERVAL = 60000 // 60 seconds when tab is hidden
const IMMEDIATE_SYNC_DEBOUNCE = 100 // 100ms debounce after a local change
const RELOAD_DELAY_MS = 1200 // brief delay before auto-reloading after a background pull

/**
 * Background auto-sync hook.
 * When cloud sync is set to 'auto' mode and the app is unlocked,
 * keeps the local data and cloud backup in sync:
 *  - Pushes shortly after any local change.
 *  - Pulls automatically when the cloud backup is detected as newer.
 *
 * Respects the app lock state: pauses entirely while locked.
 * Also pauses (slows down) when the browser tab/app is backgrounded.
 */
export function useAutoSync(locked: boolean) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const visibleRef = useRef(true)
  const dirtyDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingReloadRef = useRef(false)

  useEffect(() => {
    if (locked) {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (dirtyDebounceRef.current) {
        clearTimeout(dirtyDebounceRef.current)
        dirtyDebounceRef.current = null
      }
      return
    }

    let cancelled = false

    const syncIfReady = async () => {
      if (cancelled) return

      let settings
      try {
        settings = await getCloudSyncSettings()
      } catch (err) {
        // A transient Preferences failure shouldn't kill the polling loop.
        console.error('[AutoSync] getCloudSyncSettings failed:', err)
        return
      }
      if (!settings.enabled || settings.syncMode !== 'auto' || !settings.filePath) return

      // Only block on a missing passphrase if one was actually configured for this
      // backup but hasn't been unlocked yet this session. If the user never set an
      // encryption password (a valid, supported unencrypted sync mode), proceed —
      // pushCloudBackup/pullCloudBackup handle an undefined passphrase gracefully.
      if (!getSessionPassphrase() && (await hasStoredPassphrase())) {
        // Try to recover the passphrase from the OS secure store / desktop fallback.
        // Without this, every background sync on an already-unlocked app could
        // surface a password prompt if the webview was re-created.
        const recovered = await unlockPassphraseFromSecureStorage()
        if (!recovered) {
          console.log('[AutoSync] Backup password configured but not recovered, skipping sync')
          return
        }
        console.log('[AutoSync] Recovered session passphrase from secure storage')
      }

      let status: 'newer' | 'older' | 'same' | 'missing' | 'error'
      try {
        status = await checkCloudSyncStatus(settings.filePath)
      } catch (err) {
        console.error('[AutoSync] checkCloudSyncStatus failed:', err)
        // If local is dirty, we still want to attempt a push rather than drop the change.
        status = isDirty() ? 'older' : 'error'
      }
      console.log('[AutoSync] status:', status, 'dirty:', isDirty())

      try {
        const result = await performSync(settings.filePath)
        if (result.action === 'error') {
          console.error('[AutoSync] performSync reported an error:', result.message)
          window.dispatchEvent(new CustomEvent('sync:autoError', { detail: { message: result.message } }))
        } else if (result.action === 'pulled') {
          console.log('[AutoSync]', result.action, result.message)
          // Pages only refresh preference values on sync:pulled, not the full
          // accounts/transactions/budget data. Queue a reload. If the app is
          // currently visible we can reload now; if it's in the background we'll
          // wait until the user brings it back to the foreground.
          pendingReloadRef.current = true
          if (visibleRef.current) {
            setTimeout(async () => {
              if (pendingReloadRef.current) {
                pendingReloadRef.current = false
                // Close the native DB before tearing down the webview so the next
                // page load opens a fresh connection instead of reusing a stale one.
                try { await closeDatabase() } catch (e) { console.warn('[AutoSync] closeDatabase before reload failed:', e) }
                stashScrollForReload()
                window.location.reload()
              }
            }, RELOAD_DELAY_MS)
          }
        } else if (result.action !== 'none') {
          console.log('[AutoSync]', result.action, result.message)
        } else {
          console.log('[AutoSync] no action needed')
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error('[AutoSync] Error:', err)
        window.dispatchEvent(new CustomEvent('sync:autoError', { detail: { message } }))
      }
    }

    const tick = async () => {
      if (cancelled) return
      await syncIfReady()

      const interval = visibleRef.current
        ? isDirty()
          ? DIRTY_POLL_INTERVAL
          : POLL_INTERVAL
        : BACKGROUND_POLL_INTERVAL

      timerRef.current = setTimeout(tick, interval)
    }

    // Run once immediately on mount so an unlocked app pulls before any UI
    // conflict prompt can be shown, then start the regular polling cycle.
    syncIfReady().finally(() => {
      if (!cancelled) {
        timerRef.current = setTimeout(tick, POLL_INTERVAL)
      }
    })

    const handleDirty = () => {
      if (dirtyDebounceRef.current) clearTimeout(dirtyDebounceRef.current)
      dirtyDebounceRef.current = setTimeout(() => {
        dirtyDebounceRef.current = null
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = null
        syncIfReady().finally(() => {
          if (!cancelled) {
            timerRef.current = setTimeout(tick, POLL_INTERVAL)
          }
        })
      }, IMMEDIATE_SYNC_DEBOUNCE)
    }

    const handleVisibilityChange = async () => {
      visibleRef.current = document.visibilityState === 'visible'
      if (visibleRef.current && pendingReloadRef.current) {
        pendingReloadRef.current = false
        // Close the native DB before the reload so the reloaded page gets a fresh connection.
        try { await closeDatabase() } catch (e) { console.warn('[AutoSync] closeDatabase before visibility reload failed:', e) }
        stashScrollForReload()
        window.location.reload()
      }
    }

    window.addEventListener('sync:dirty', handleDirty)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      cancelled = true
      if (timerRef.current) clearTimeout(timerRef.current)
      if (dirtyDebounceRef.current) clearTimeout(dirtyDebounceRef.current)
      window.removeEventListener('sync:dirty', handleDirty)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [locked])
}
