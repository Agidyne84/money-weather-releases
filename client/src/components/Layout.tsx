import React, { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import ConnectionStatus from './ConnectionStatus'
import ScrollToTop from './ScrollToTop'
import ScrollRestoration from './ScrollRestoration'
import MobileBottomNav from './MobileBottomNav'
import AppLock from './AppLock'
import FirstTimeLockSetup from './FirstTimeLockSetup'
import MobileUpdatePrompt from './MobileUpdatePrompt'
import AppVersion from './AppVersion'
import { isLockEnabled, isLockSetupComplete, shouldRequireAuth, markAuthenticated, LOCK_TIMEOUT_MINUTES } from '../services/lockService'
import { getCloudSyncSettings, checkCloudSyncStatus, pullCloudBackup, pushCloudBackup, refreshLocalPreferences } from '../services/syncEngine'
import { isDirty } from '../services/dirtyTracker'
import { getSessionPassphrase, unlockPassphraseFromSecureStorage } from '../services/securePassphrase'
import { useAutoSync } from '../hooks/useAutoSync'

function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform()
}

interface UpdateProgress {
  percent: number
  transferred: number
  total: number
}

const UpdateStatus: React.FC = () => {
  const [progress, setProgress] = useState<UpdateProgress | null>(null)
  const [downloaded, setDownloaded] = useState(false)

  useEffect(() => {
    const api = (window as any).electronAPI
    if (!api) return

    const handleProgress = (_: any, data: UpdateProgress) => setProgress(data)
    const handleDone = () => { setProgress(null); setDownloaded(true) }

    api.onUpdateDownloadProgress?.(handleProgress)
    api.onUpdateDownloaded?.(handleDone)
    // No cleanup needed — these run for app lifetime
  }, [])

  if (downloaded) {
    return (
      <div className="px-4 py-1 bg-green-50 border-b border-green-200 text-center">
        <span className="text-xs text-green-700 font-medium">Update downloaded — restart the app to apply it</span>
      </div>
    )
  }

  if (!progress) return null

  return (
    <div className="px-4 py-1 bg-blue-50 border-b border-blue-200">
      <div className="max-w-7xl mx-auto flex items-center gap-2">
        <span className="text-xs text-blue-700 font-medium">Downloading update… {progress.percent}%</span>
        <div className="flex-1 h-1.5 bg-blue-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-600 rounded-full transition-all duration-300"
            style={{ width: `${progress.percent}%` }}
          />
        </div>
      </div>
    </div>
  )
}

const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation()
  const [locked, setLocked] = useState(false)
  const [lockReady, setLockReady] = useState(false)
  const [setupComplete, setSetupComplete] = useState<boolean | null>(null)
  const [syncConflict, setSyncConflict] = useState<{ open: boolean; filePath: string | null }>({ open: false, filePath: null })
  const [syncAction, setSyncAction] = useState<'accept' | 'reject' | null>(null)
  const [autoSyncError, setAutoSyncError] = useState<string | null>(null)

  const lockedRef = useRef(locked)
  useEffect(() => {
    lockedRef.current = locked
  }, [locked])

  useEffect(() => {
    let backgroundedAt: number | null = null
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const IDLE_LOCK_MS = LOCK_TIMEOUT_MINUTES * 60 * 1000
    let lastAuthRefresh = 0

    const lockIfEnabled = async () => {
      const enabled = await isLockEnabled()
      if (enabled) setLocked(true)
    }

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        console.log('[Layout] Idle timeout reached, locking app')
        lockIfEnabled()
      }, IDLE_LOCK_MS)
      // Keep last_authenticated tracking recent activity (throttled) so an app
      // reload doesn't lock just because 15 min passed since the actual unlock.
      const now = Date.now()
      if (now - lastAuthRefresh > 60_000) {
        lastAuthRefresh = now
        markAuthenticated().catch(() => {})
      }
    }

    const init = async () => {
      const complete = await isLockSetupComplete()
      setSetupComplete(complete)

      let shouldLock = false
      if (complete) {
        const enabled = await isLockEnabled()
        console.log('[Layout] isLockEnabled =', enabled)
        // Respect the inactivity timeout instead of forcing a lock on every mount.
        if (enabled) shouldLock = await shouldRequireAuth()
      }

      setLockReady(true)

      if (shouldLock) {
        setLocked(true)
        // Skip all background checks while the app is locked
        return
      }

      // If we are not locking, this is effectively an "unlock" state (fresh mount,
      // resume, or reload). Make sure the cloud sync passphrase is recovered so
      // sync does not prompt for the backup password while the app is already open.
      await handleUnlock()

      // Start the foreground idle timer now that the app is unlocked.
      resetIdleTimer()

      // After lock init, check cloud sync status (only when NOT locked).
      // In auto mode, let useAutoSync handle the pull without surfacing a dialog.
      try {
        const syncSettings = await getCloudSyncSettings()
        if (syncSettings.enabled && syncSettings.filePath && syncSettings.syncMode !== 'auto') {
          const status = await checkCloudSyncStatus(syncSettings.filePath)
          if (status === 'newer') {
            setSyncConflict({ open: true, filePath: syncSettings.filePath })
          }
        }
      } catch (e) {
        console.error('[Layout] Cloud sync check failed:', e)
      }
    }
    init()

    // Listen for runtime sync conflict events from useAutoSync
    const handleConflict = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail?.filePath) {
        setSyncConflict({ open: true, filePath: detail.filePath })
      }
    }
    window.addEventListener('sync:conflict', handleConflict)

    // Listen for successful pulls so pages can re-read preferences
    const handlePulled = () => {
      console.log('[Layout] sync:pulled event received')
    }
    window.addEventListener('sync:pulled', handlePulled)

    // Surface background auto-sync failures instead of only logging them silently,
    // so "automatic" sync problems are actually visible to the user.
    let autoErrorTimer: ReturnType<typeof setTimeout> | null = null
    const handleAutoSyncError = (e: Event) => {
      const detail = (e as CustomEvent).detail
      setAutoSyncError(detail?.message || 'Automatic sync failed')
      if (autoErrorTimer) clearTimeout(autoErrorTimer)
      autoErrorTimer = setTimeout(() => setAutoSyncError(null), 8000)
    }
    window.addEventListener('sync:autoError', handleAutoSyncError)

    // Prompt to save on close if dirty
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty()) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    // Track user activity to reset the foreground idle timer.
    const userActivityEvents = ['pointerdown', 'keydown', 'touchstart', 'scroll']
    const handleUserActivity = () => {
      if (!lockedRef.current) resetIdleTimer()
    }
    userActivityEvents.forEach((event) => {
      document.addEventListener(event, handleUserActivity, { passive: true })
    })

    // Track background time and re-lock after the inactivity timeout (native only)
    const handleVisibilityChange = () => {
      if (!isNativePlatform()) return
      if (document.visibilityState === 'hidden') {
        backgroundedAt = Date.now()
        console.log('[Layout] App backgrounded at', backgroundedAt)
      } else if (document.visibilityState === 'visible') {
        console.log('[Layout] App resumed. backgroundedAt =', backgroundedAt)
        if (backgroundedAt) {
          const elapsedMinutes = (Date.now() - backgroundedAt) / (1000 * 60)
          console.log('[Layout] Minutes in background:', elapsedMinutes)
          if (elapsedMinutes > LOCK_TIMEOUT_MINUTES) {
            console.log(`[Layout] Re-locking app (${LOCK_TIMEOUT_MINUTES}+ min in background)`)
            lockIfEnabled()
          }
          backgroundedAt = null
        }
        // Reset idle timer on resume as well.
        if (!lockedRef.current) resetIdleTimer()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      if (idleTimer) clearTimeout(idleTimer)
      if (autoErrorTimer) clearTimeout(autoErrorTimer)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('beforeunload', handleBeforeUnload)
      window.removeEventListener('sync:conflict', handleConflict)
      window.removeEventListener('sync:pulled', handlePulled)
      window.removeEventListener('sync:autoError', handleAutoSyncError)
      userActivityEvents.forEach((event) => {
        document.removeEventListener(event, handleUserActivity)
      })
    }
  }, [])

  const handleUnlock = async () => {
    setLocked(false)
    // The PIN/biometric unlock paths in AppLock/lockService already try to recover
    // the cloud sync passphrase. As a fallback (e.g. secure storage delayed or
    // biometric-only setup), attempt recovery here too so sync can run without
    // prompting for the backup password again.
    try {
      if (!getSessionPassphrase()) {
        const ok = await unlockPassphraseFromSecureStorage()
        console.log('[Layout] Unlock passphrase recovery from secure storage:', ok)
      }
    } catch (e) {
      console.warn('[Layout] Could not recover cloud sync passphrase on unlock:', e)
    }
  }

  const handleSyncAccept = async () => {
    if (!syncConflict.filePath || syncAction) return
    setSyncAction('accept')
    try {
      const passphrase = getSessionPassphrase()
      if (!passphrase) {
        const recovered = await unlockPassphraseFromSecureStorage()
        if (!recovered) {
          window.alert('Please enter your PIN to unlock the cloud sync password in Setup > Cloud Sync.')
          setSyncConflict({ open: false, filePath: null })
          return
        }
      }
      const result = await pullCloudBackup(syncConflict.filePath)
      await refreshLocalPreferences()
      window.dispatchEvent(new CustomEvent('sync:pulled', { detail: result }))
      setSyncConflict({ open: false, filePath: null })
    } catch (e: any) {
      console.error('[Layout] Sync accept failed:', e)
      window.alert(`Failed to pull from cloud: ${e.message || 'Unknown error'}`)
    } finally {
      setSyncAction(null)
    }
  }

  const handleSyncReject = async () => {
    if (!syncConflict.filePath || syncAction) return
    setSyncAction('reject')
    try {
      const passphrase = getSessionPassphrase()
      if (!passphrase) {
        const recovered = await unlockPassphraseFromSecureStorage()
        if (!recovered) {
          window.alert('Please enter your PIN to unlock the cloud sync password in Setup > Cloud Sync.')
          setSyncConflict({ open: false, filePath: null })
          return
        }
      }
      await pushCloudBackup(syncConflict.filePath)
      setSyncConflict({ open: false, filePath: null })
    } catch (e: any) {
      console.error('[Layout] Sync reject (push) failed:', e)
      window.alert(`Failed to push to cloud: ${e.message || 'Unknown error'}`)
    } finally {
      setSyncAction(null)
    }
  }

  const handleSetupComplete = () => {
    setSetupComplete(true)
    // App unlocks immediately after PIN creation — user already authenticated
  }

  const isActive = (path: string) => location.pathname === path

  useAutoSync(locked)

  return (
    <div className={`bg-gray-50 ${isNativePlatform() ? 'h-screen flex flex-col overflow-hidden' : 'min-h-screen'}`}>
      {setupComplete === false && <FirstTimeLockSetup onComplete={handleSetupComplete} />}
      {lockReady && locked && <AppLock onUnlock={handleUnlock} />}

      {!locked && <UpdateStatus />}
      {isNativePlatform() && !locked && <MobileUpdatePrompt />}

      {/* Auto-sync failure toast */}
      {autoSyncError && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] bg-red-600 text-white text-xs px-4 py-2 rounded-full shadow-lg max-w-[90vw] flex items-center gap-2">
          <span className="truncate">Auto-sync failed: {autoSyncError}</span>
          <button onClick={() => setAutoSyncError(null)} className="font-bold px-1">×</button>
        </div>
      )}

      {/* Sync Conflict Dialog */}
      {syncConflict.open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black bg-opacity-50">
          <div className="bg-white rounded-lg shadow-xl p-6 max-w-md w-full mx-4">
            <h2 className="text-lg font-semibold text-gray-900 mb-2">Cloud Backup Changed</h2>
            <p className="text-sm text-gray-600 mb-4">
              The cloud backup file has been updated by another device.
              Would you like to accept the remote changes or keep your local data?
            </p>
            {syncAction ? (
              <div className="flex items-center justify-end gap-2 text-sm text-gray-700">
                <svg className="animate-spin h-4 w-4 text-blue-600" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                </svg>
                <span>{syncAction === 'accept' ? 'Pulling remote backup…' : 'Pushing local backup…'}</span>
              </div>
            ) : (
              <div className="flex gap-3 justify-end">
                <button
                  onClick={handleSyncReject}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md"
                >
                  Keep Local
                </button>
                <button
                  onClick={handleSyncAccept}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                >
                  Accept Remote
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Header */}
      <header className="bg-white shadow-sm border-b border-gray-200 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            <div className="flex flex-col justify-center">
              <h1 className="text-xl font-bold text-gray-900 leading-tight">Money Weather</h1>
              {!isNativePlatform() && (
                <p className="text-xs text-gray-500 leading-tight">A complete budgeting app which forecasts future transactions to help identify and resolve low balance periods</p>
              )}
            </div>
            <img
              src={typeof window !== 'undefined' && window.location.protocol === 'file:' ? new URL('icon-64.png', window.location.href).href : '/icon-64.png'}
              alt="Money Weather"
              className="h-10 w-10 object-contain"
            />
          </div>
        </div>
      </header>

      {/* Desktop Navigation */}
      {!isNativePlatform() && (
        <nav className="bg-white shadow-sm">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex space-x-6 overflow-x-auto whitespace-nowrap scrollbar-hide">
              <Link
                to="/"
                className={`inline-flex items-center px-1 pt-1 border-b-2 text-sm font-medium ${
                  isActive('/')
                    ? 'border-blue-500 text-gray-900'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                Dashboard
              </Link>
              <Link
                to="/budget"
                className={`inline-flex items-center px-1 pt-1 border-b-2 text-sm font-medium ${
                  isActive('/budget')
                    ? 'border-blue-500 text-gray-900'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                Budget
              </Link>
              <Link
                to="/forecast"
                className={`inline-flex items-center px-1 pt-1 border-b-2 text-sm font-medium ${
                  isActive('/forecast')
                    ? 'border-blue-500 text-gray-900'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                Forecast
              </Link>
              <Link
                to="/history"
                className={`inline-flex items-center px-1 pt-1 border-b-2 text-sm font-medium ${
                  isActive('/history')
                    ? 'border-blue-500 text-gray-900'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                History
              </Link>
              <Link
                to="/setup"
                className={`inline-flex items-center px-1 pt-1 border-b-2 text-sm font-medium ${
                  isActive('/setup')
                    ? 'border-blue-500 text-gray-900'
                    : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                }`}
              >
                Setup
              </Link>
            </div>
          </div>
        </nav>
      )}

      {/* Main Content */}
      <main className={`max-w-7xl mx-auto w-full sm:px-6 lg:px-8 ${isNativePlatform() ? 'flex-1 overflow-hidden pb-28' : 'py-2'}`}>
        {isNativePlatform() ? (
          <div data-scroll-container className="px-4 py-2 sm:px-0 h-full overflow-y-auto">
            {children}
            <AppVersion />
          </div>
        ) : (
          <div className="px-4 py-2 sm:px-0">
            {children}
          </div>
        )}
      </main>

      {!isNativePlatform() && <ConnectionStatus />}

      {isNativePlatform() && <MobileBottomNav />}

      <ScrollToTop />
      <ScrollRestoration />
    </div>
  )
}

export default Layout
