// Sync v2 — device keystore.
// Holds secrets that must be readable WITHOUT the UI being unlocked (the vault
// data key, OAuth refresh tokens) so background sync keeps working.
//
// Storage by platform:
//   Android/iOS: OS keystore via @aparajita/capacitor-secure-storage,
//                with a Capacitor Preferences fallback (same pattern as the SMK).
//   Electron:    safeStorage (DPAPI) encrypted map kept by the main process,
//                reached via the secure:* IPC channels.
//   Web/other:   Preferences only.

import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import { SecureStorage } from '@aparajita/capacitor-secure-storage'

const isNative = Capacitor.isNativePlatform()

function electronSecure(): {
  secureSet: (key: string, value: string) => Promise<boolean>
  secureGet: (key: string) => Promise<string | null>
  secureRemove: (key: string) => Promise<void>
} | null {
  const api = (window as any).electronAPI
  return api && typeof api.secureGet === 'function' ? api : null
}

export async function storeSecret(key: string, value: string): Promise<void> {
  if (isNative) {
    try {
      await SecureStorage.set(key, value)
    } catch (err) {
      console.warn('[deviceKeystore] SecureStorage.set failed:', err)
    }
    // Preferences fallback: OS keystore reads occasionally fail after
    // restarts/updates; keeping a copy preserves recoverability.
    try {
      await Preferences.set({ key, value })
    } catch (err) {
      console.warn('[deviceKeystore] Preferences.set failed:', err)
    }
    return
  }

  const electron = electronSecure()
  if (electron) {
    try {
      const ok = await electron.secureSet(key, value)
      if (ok) return
    } catch (err) {
      console.warn('[deviceKeystore] secureSet failed:', err)
    }
  }
  // Browser-dev / safeStorage-unavailable fallback
  await Preferences.set({ key, value })
}

export async function getSecret(key: string): Promise<string | null> {
  if (isNative) {
    try {
      const v = await SecureStorage.get(key)
      if (typeof v === 'string' && v) return v
    } catch (err) {
      console.warn('[deviceKeystore] SecureStorage.get failed:', err)
    }
    try {
      const { value } = await Preferences.get({ key })
      if (value) return value
    } catch (err) {
      console.warn('[deviceKeystore] Preferences.get failed:', err)
    }
    return null
  }

  const electron = electronSecure()
  if (electron) {
    try {
      const v = await electron.secureGet(key)
      if (v) return v
    } catch (err) {
      console.warn('[deviceKeystore] secureGet failed:', err)
    }
  }
  try {
    const { value } = await Preferences.get({ key })
    return value || null
  } catch {
    return null
  }
}

export async function removeSecret(key: string): Promise<void> {
  if (isNative) {
    try {
      await SecureStorage.remove(key)
    } catch {
      // ignore
    }
    try {
      await Preferences.remove({ key })
    } catch {
      // ignore
    }
    return
  }

  const electron = electronSecure()
  if (electron) {
    try {
      await electron.secureRemove(key)
    } catch (err) {
      console.warn('[deviceKeystore] secureRemove failed:', err)
    }
  }
  try {
    await Preferences.remove({ key })
  } catch {
    // ignore
  }
}
