// Shared forecast pipeline — single code path for Forecast and Dashboard.
// fetchForecastInputs loads the raw data (full transaction list + full
// history window); buildForecast runs the engine over it so both pages see
// identical forecasts, transfer handling, overrides and low-balance alerts.
import { Account, Category, Transaction, BalanceForecast, ForecastTransaction, LowBalanceAnalysis } from '../types'
import { accountsApi, categoriesApi, transactionsApi, historyApi } from '../services/database'
import { formatDateForStorage } from './dateUtils'
import { generateBalanceForecast, generateForecastTransactions, generateLowBalanceAnalysis } from './forecastEngine'

export interface ForecastInputs {
  accounts: Account[]
  categories: Category[]
  transactions: Transaction[]
  history: any[]
}

/**
 * Optional predicate deciding whether a forecast item is included.
 * 'recurring' = budget transaction occurrences; 'oneTime' = unposted manual
 * history entries. When omitted everything is included (legacy behavior).
 */
export type ForecastInclude = (item: any, kind: 'recurring' | 'oneTime') => boolean

export interface ForecastResult {
  postedKeys: Set<string>
  forecasts: BalanceForecast[]
  forecastTxns: ForecastTransaction[]
  lowBalance: LowBalanceAnalysis[]
}

export async function fetchForecastInputs(endDate: Date): Promise<ForecastInputs> {
  const endYmd = formatDateForStorage(endDate)
  const [accounts, categories, transactions, history] = await Promise.all([
    accountsApi.getAll(),
    categoriesApi.getAll(),
    transactionsApi.getAll(1000, 0),
    // Pull history rows anchored to any of our transactions so we can hide
    // forecast occurrences that have already been posted.
    historyApi.getAll({ endDate: endYmd, limit: 1000, includeUnposted: true, includeSuppressed: true, includeExcluded: true }),
  ])
  return { accounts, categories, transactions, history }
}

export function buildForecast(inputs: ForecastInputs, startDate: Date, endDate: Date, include?: ForecastInclude, floorStart?: Date): ForecastResult {
  // Only filter out actually-posted history rows (isPosted=true and not
  // excluded). This correctly covers bank imports, accepted forecast rows,
  // and auto-accepted rows, while letting unposted rows reappear when the
  // start date moves backward. Manual history rows with no transaction_id
  // don't suppress any forecast row.
  const postedKeys = new Set<string>(
    inputs.history
      .filter(h => !!h.transactionId && h.isPosted && !h.isExcluded)
      .map(h => `${h.transactionId}|${formatDateForStorage(h.date)}`)
  )

  const forecasts = generateBalanceForecast(inputs.accounts, inputs.transactions, startDate, endDate, postedKeys, inputs.history, include)

  // Pass history data so manual edit overrides are applied to forecast rows
  const rawForecastTxns = generateForecastTransactions(
    inputs.transactions, inputs.categories, inputs.accounts, startDate, endDate, inputs.history
  )
  const forecastTxns = rawForecastTxns.filter(ftx => {
    const key = `${ftx.transactionId}|${formatDateForStorage(ftx.date)}`
    if (postedKeys.has(key)) return false
    if (include) {
      const kind = String(ftx.id).startsWith('manual_') ? 'oneTime' : 'recurring'
      return include(ftx, kind)
    }
    return true
  })

  const lowBalance = generateLowBalanceAnalysis(inputs.accounts, forecasts, floorStart ?? startDate)

  return { postedKeys, forecasts, forecastTxns, lowBalance }
}

export type ForecastPreset = 'all' | 'essentials' | 'recurring'

/**
 * A category is "flexible" when it or its parent is marked flexible —
 * flexible categories are discretionary spending, eligible for filtering
 * out of the essentials-only chart preset.
 */
export function isCategoryFlexible(categories: Category[], categoryId?: string): boolean {
  if (!categoryId) return false
  const category = categories.find(c => c.id === categoryId)
  if (!category) return false
  if (category.isFlexible) return true
  if (category.parentId) {
    const parent = categories.find(c => c.id === category.parentId)
    if (parent?.isFlexible) return true
  }
  return false
}

/**
 * Map a chart preset to a ForecastInclude predicate.
 *  - 'all'        → undefined (no filtering, legacy behavior)
 *  - 'essentials' → drops expense items in flexible categories
 *  - 'recurring'  → drops manual one-time rows entirely
 */
export function presetInclude(preset: ForecastPreset, categories: Category[]): ForecastInclude | undefined {
  if (preset === 'all') return undefined
  if (preset === 'recurring') return (_item, kind) => kind === 'recurring'
  return (item, _kind) => !(item?.type === 'expense' && isCategoryFlexible(categories, item?.categoryId))
}
