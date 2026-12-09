// Warning suppression service — remembers which "don't warn me again"
// checkboxes the user has ticked. Stored in the synced user_preferences
// table so suppression (and the Setup-page reset) follows the backup.

import { preferencesApi } from './database'

const SUPPRESSED_KEY = 'suppressed_warnings'

export const WARNING_IDS = {
  forecastDateForward: 'forecast_date_forward',
} as const

export type WarningId = (typeof WARNING_IDS)[keyof typeof WARNING_IDS]

async function readSuppressed(): Promise<string[]> {
  try {
    const prefs = await preferencesApi.getAll()
    const parsed = JSON.parse(prefs[SUPPRESSED_KEY] || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export async function isWarningSuppressed(id: WarningId): Promise<boolean> {
  return (await readSuppressed()).includes(id)
}

export async function suppressWarning(id: WarningId): Promise<void> {
  const suppressed = await readSuppressed()
  if (!suppressed.includes(id)) {
    suppressed.push(id)
    await preferencesApi.set(SUPPRESSED_KEY, JSON.stringify(suppressed))
  }
}

export async function resetWarnings(): Promise<void> {
  await preferencesApi.set(SUPPRESSED_KEY, '[]')
}
