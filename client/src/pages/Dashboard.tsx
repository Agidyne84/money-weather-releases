import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { Account, BalanceForecast, Transaction, LowBalanceAnalysis } from '../types'
import { preferencesApi } from '../services/database'
import { fetchForecastInputs, buildForecast, presetInclude, ForecastInputs, ForecastPreset } from '../utils/forecastModel'
import { isCashAccount, cashOnHandAt, floorAt } from '../../../shared/forecast/floor'
import { isTransactionOnDate } from '../../../shared/recurrence'
import { createSafeDate, formatDateForDisplay, formatDateForStorage } from '../utils/dateUtils'
import { AnalyticsWidget, BalanceForecastChart, SpendingTrendChart, MonthCompareChart } from '../components/analytics'
import type { MonthSeries } from '../components/analytics/MonthCompareChart'

type CardId =
  | 'totalBalance'
  | 'lowestBalance'
  | 'cashOnHand'
  | 'spendingByCategory'
  | 'accountBalances'
  | 'lowBalanceAlerts'
  | 'monthCompare'
  | 'balanceForecast'
  | 'spendingTrend'

interface CardLayout {
  id: CardId
  hidden?: boolean
  half?: boolean
}

const CARD_TITLES: Record<CardId, string> = {
  totalBalance: 'Total Balance',
  lowestBalance: 'Lowest Balance',
  cashOnHand: 'Cash on Hand',
  spendingByCategory: 'Spending by Category',
  accountBalances: 'Account Balances',
  lowBalanceAlerts: 'Low Balance Alerts',
  monthCompare: 'Monthly Spending Comparison',
  balanceForecast: 'Balance Forecast',
  spendingTrend: 'Historical Spending Trend',
}

const DEFAULT_LAYOUT: CardLayout[] = [
  { id: 'lowBalanceAlerts' },
  { id: 'balanceForecast' },
  { id: 'totalBalance', half: true },
  { id: 'lowestBalance', half: true },
  { id: 'cashOnHand' },
  { id: 'spendingByCategory', half: true },
  { id: 'accountBalances', half: true },
  { id: 'monthCompare' },
  { id: 'spendingTrend' },
]

// Desktop and mobile keep independent layouts — but both are stored in the
// synced preferences table, so all desktops share one layout and all
// phones/tablets share the other.
const LAYOUT_PREF_KEY = Capacitor.isNativePlatform()
  ? 'dashboard_layout_mobile'
  : 'dashboard_layout_desktop'

function mergeLayout(saved: unknown): CardLayout[] {
  if (!Array.isArray(saved)) return DEFAULT_LAYOUT
  const known = new Set(DEFAULT_LAYOUT.map(c => c.id))
  const merged = (saved as CardLayout[]).filter(c => c && known.has(c.id))
  DEFAULT_LAYOUT.forEach(d => {
    if (!merged.some(c => c.id === d.id)) merged.push({ ...d })
  })
  return merged.length ? merged : DEFAULT_LAYOUT
}

const Dashboard: React.FC = () => {
  const navigate = useNavigate()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [transactions, setTransactions] = useState<any[]>([])
  const [categories, setCategories] = useState<any[]>([])
  const [history, setHistory] = useState<any[]>([])
  const [forecasts, setForecasts] = useState<BalanceForecast[]>([])
  const [forecastInputs, setForecastInputs] = useState<ForecastInputs | null>(null)
  const [loading, setLoading] = useState(true)

  // Chart controls
  const [chartStartDate, setChartStartDate] = useState(formatDateForStorage(new Date()))
  // The plan's forecast start date — floors ramp from here; separate from the
  // chart's view window (chartStartDate), which the user can move freely.
  const [forecastStartDate, setForecastStartDate] = useState(formatDateForStorage(new Date()))
  const [chartMonths, setChartMonths] = useState(3)
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([])
  const [lowBalanceAnalysis, setLowBalanceAnalysis] = useState<LowBalanceAnalysis[]>([])
  // Chart data + tooltip rows may be preset-filtered; the unfiltered results
  // still drive Low Balance Alerts, Lowest Balance and Cash on Hand.
  const [forecastPreset, setForecastPreset] = useState<ForecastPreset>('all')
  const [forecastTxns, setForecastTxns] = useState<any[]>([])
  const [unfilteredForecasts, setUnfilteredForecasts] = useState<BalanceForecast[]>([])
  const [showCashOnHand, setShowCashOnHand] = useState(false)
  const [showFloors, setShowFloors] = useState(true)

  // Account selection for bar chart
  const [barChartSelectedIds, setBarChartSelectedIds] = useState<string[]>([])

  // Category toggle for spending chart
  const [spendingCategoryMode, setSpendingCategoryMode] = useState<'parent' | 'child'>('parent')
  const [spendingExpanded, setSpendingExpanded] = useState(false)

  // Account selection for spending trend chart
  const [trendSelectedAccountIds, setTrendSelectedAccountIds] = useState<string[]>([])
  const [trendEndDate, setTrendEndDate] = useState(formatDateForStorage(new Date()))
  const [trendMonths, setTrendMonths] = useState(6)

  // Month-over-month comparison card
  const [compareMonths, setCompareMonths] = useState(1)

  // Dashboard layout + customize mode
  const [layout, setLayout] = useState<CardLayout[]>(DEFAULT_LAYOUT)
  const [customizing, setCustomizing] = useState(false)

  const saveLayout = (next: CardLayout[]) => {
    setLayout(next)
    preferencesApi.set(LAYOUT_PREF_KEY, JSON.stringify(next)).catch((e: any) => {
      console.error('[Dashboard] Failed to save layout:', e)
    })
  }

  const moveCard = (id: CardId, dir: -1 | 1) => {
    const idx = layout.findIndex(c => c.id === id)
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= layout.length) return
    const next = [...layout]
    const [card] = next.splice(idx, 1)
    next.splice(target, 0, card)
    saveLayout(next)
  }

  const toggleCardHidden = (id: CardId) => {
    saveLayout(layout.map(c => c.id === id ? { ...c, hidden: !c.hidden } : c))
  }

  const toggleCardWidth = (id: CardId) => {
    saveLayout(layout.map(c => c.id === id ? { ...c, half: !c.half } : c))
  }

  // Read forecast start date, layout from database preferences on mount,
  // with localStorage fallback
  useEffect(() => {
    const init = async () => {
      try {
        const prefs = await preferencesApi.getAll()
        if (prefs['forecast_start_date']) {
          setChartStartDate(prefs['forecast_start_date'])
          setForecastStartDate(prefs['forecast_start_date'])
          localStorage.setItem('forecastStartDate', prefs['forecast_start_date'])
        } else {
          const fallback = localStorage.getItem('forecastStartDate') || formatDateForStorage(new Date())
          setChartStartDate(fallback)
          setForecastStartDate(fallback)
          await preferencesApi.set('forecast_start_date', fallback).catch(() => {})
        }
        if (prefs['dashboard_forecast_preset'] === 'essentials' || prefs['dashboard_forecast_preset'] === 'recurring') {
          setForecastPreset(prefs['dashboard_forecast_preset'] as ForecastPreset)
        }
        if (prefs['dashboard_show_cash_on_hand']) {
          setShowCashOnHand(prefs['dashboard_show_cash_on_hand'] === 'true')
        }
        if (prefs['dashboard_show_floors']) {
          setShowFloors(prefs['dashboard_show_floors'] !== 'false')
        }
        if (prefs[LAYOUT_PREF_KEY]) {
          setLayout(mergeLayout(JSON.parse(prefs[LAYOUT_PREF_KEY])))
        }
      } catch (e) {
        console.error('[Dashboard] Failed to read preferences:', e)
        const fallback = localStorage.getItem('forecastStartDate') || formatDateForStorage(new Date())
        setChartStartDate(fallback)
        setForecastStartDate(fallback)
      }
    }
    init()
  }, [])

  // Listen for sync pulls so we pick up remote data, start date and layout changes
  useEffect(() => {
    const handlePulled = async () => {
      try {
        const prefs = await preferencesApi.getAll()
        if (prefs['forecast_start_date']) {
          setChartStartDate(prefs['forecast_start_date'])
          setForecastStartDate(prefs['forecast_start_date'])
          localStorage.setItem('forecastStartDate', prefs['forecast_start_date'])
        }
        if (prefs['dashboard_forecast_preset'] === 'essentials' || prefs['dashboard_forecast_preset'] === 'recurring' || prefs['dashboard_forecast_preset'] === 'all') {
          setForecastPreset(prefs['dashboard_forecast_preset'] as ForecastPreset)
        }
        if (prefs['dashboard_show_cash_on_hand']) {
          setShowCashOnHand(prefs['dashboard_show_cash_on_hand'] === 'true')
        }
        if (prefs['dashboard_show_floors']) {
          setShowFloors(prefs['dashboard_show_floors'] !== 'false')
        }
        if (prefs[LAYOUT_PREF_KEY]) {
          setLayout(mergeLayout(JSON.parse(prefs[LAYOUT_PREF_KEY])))
        }
      } catch (e) {
        console.error('[Dashboard] Failed to refresh preferences after sync:', e)
      }
      // Refresh all card data — the pulled backup may contain newer history
      // and transactions (the trend/comparison cards were stale without this).
      loadDashboardData({ silent: true })
    }
    window.addEventListener('sync:pulled', handlePulled)
    return () => window.removeEventListener('sync:pulled', handlePulled)
  }, [])

  useEffect(() => {
    loadDashboardData()
  }, [])

  // Fetches data only — forecast computation lives in the single effect below
  // so callers (mount, sync:pulled) can't observe stale chart-control state.
  const loadDashboardData = async ({ silent = false }: { silent?: boolean } = {}) => {
    try {
      if (!silent) setLoading(true)

      // Load all forecast inputs via the shared pipeline (same data the
      // Forecast page sees — full transaction list, full history window).
      // The window is date-independent: history is date-DESC/limit-1000, so a
      // far end date is safe and keeps future one-time entries in the inputs
      // when the user widens chartMonths.
      const endDate = new Date()
      endDate.setMonth(endDate.getMonth() + 61)
      const inputs = await fetchForecastInputs(endDate)
      const accountsData = inputs.accounts

      setAccounts(accountsData)
      // On silent refreshes keep the user's existing selections — only seed
      // defaults when nothing is selected yet.
      setBarChartSelectedIds(prev => prev.length ? prev : accountsData.map((a: any) => a.id))
      setTrendSelectedAccountIds(prev => prev.length ? prev : accountsData.map((a: any) => a.id))
      setTransactions(inputs.transactions)
      setCategories(inputs.categories)
      setForecastInputs(inputs)
      // The spending charts consume only posted, non-excluded, non-suppressed
      // rows (suppressed rows are deleted forecast occurrences, not spending).
      setHistory(inputs.history.filter(h => h.isPosted && !h.isExcluded && !h.isSuppressed))

      // Default chart selection to checking accounts
      const checkingIds = accountsData
        .filter((a: any) => a.type === 'checking')
        .map((a: any) => a.id)
      setSelectedAccountIds(prev => prev.length ? prev : checkingIds)

    } catch (error) {
      console.error('Error loading dashboard data:', error)
    } finally {
      setLoading(false)
    }
  }

  // Runs the unfiltered build (alerts + cards) and, when a preset is active,
  // a second filtered build for the chart and its tooltip rows.
  const applyForecastResults = (inputs: ForecastInputs, startDate: Date, endDate: Date) => {
    const floorStart = createSafeDate(forecastStartDate)
    const full = buildForecast(inputs, startDate, endDate, undefined, floorStart)
    const include = presetInclude(forecastPreset, inputs.categories)
    const chart = include ? buildForecast(inputs, startDate, endDate, include, floorStart) : full
    setForecasts(chart.forecasts)
    setForecastTxns(chart.forecastTxns)
    setUnfilteredForecasts(full.forecasts)
    setLowBalanceAnalysis(full.lowBalance)
  }

  // Single compute pass: runs whenever inputs or any chart control changes.
  useEffect(() => {
    if (!forecastInputs) return
    const startDate = createSafeDate(chartStartDate)
    const endDate = createSafeDate(chartStartDate)
    endDate.setMonth(endDate.getMonth() + chartMonths)
    applyForecastResults(forecastInputs, startDate, endDate)
  }, [forecastInputs, chartStartDate, chartMonths, forecastStartDate, forecastPreset])

  const selectForecastPreset = (preset: ForecastPreset) => {
    setForecastPreset(preset)
    preferencesApi.set('dashboard_forecast_preset', preset).catch((e: any) => {
      console.error('[Dashboard] Failed to save forecast preset:', e)
    })
  }

  const toggleCashOnHand = (on: boolean) => {
    setShowCashOnHand(on)
    preferencesApi.set('dashboard_show_cash_on_hand', on ? 'true' : 'false').catch((e: any) => {
      console.error('[Dashboard] Failed to save cash-on-hand pref:', e)
    })
  }

  const toggleFloors = (on: boolean) => {
    setShowFloors(on)
    preferencesApi.set('dashboard_show_floors', on ? 'true' : 'false').catch((e: any) => {
      console.error('[Dashboard] Failed to save floors pref:', e)
    })
  }

  // Monthly amount calculation (mirrors Budget.tsx logic)
  const getTransactionMonthlyAmount = (transaction: Transaction): number => {
    const startDate = createSafeDate(transaction.startDate)
    const endDate = transaction.endDate ? createSafeDate(transaction.endDate) : null
    const yearLater = new Date(startDate)
    yearLater.setFullYear(yearLater.getFullYear() + 1)
    const windowEnd = endDate && endDate < yearLater ? endDate : yearLater
    let count = 0
    const d = new Date(startDate)
    while (d.getTime() <= windowEnd.getTime()) {
      if (isTransactionOnDate(transaction, d)) count++
      d.setDate(d.getDate() + 1)
    }
    if (endDate) {
      const activeMonths = Math.max(1,
        (windowEnd.getFullYear() - startDate.getFullYear()) * 12 +
        (windowEnd.getMonth() - startDate.getMonth()) +
        1
      )
      return (count * transaction.amount) / activeMonths
    }
    const unit = transaction.frequency?.unit?.toLowerCase() || 'months'
    if (unit === 'months') return transaction.amount
    if (unit === 'years') return transaction.amount / 12
    return (count * transaction.amount) / 12
  }

  // Analytics data processing
  const getSpendingByCategory = () => {
    const expenses = transactions.filter((t: any) => t.type === 'expense')
    if (expenses.length === 0) return []

    const totals = new Map<string, { label: string; value: number; color: string }>()

    expenses.forEach((t: any) => {
      const category = categories.find(c => c.id === t.categoryId)

      let key: string
      let label: string
      let color: string

      if (spendingCategoryMode === 'parent') {
        const parent = category?.parentId ? categories.find(c => c.id === category.parentId) : undefined
        if (parent) {
          key = parent.id
          label = parent.name
          color = parent.color || '#6B7280'
        } else if (category) {
          key = category.id
          label = category.name
          color = category.color || '#6B7280'
        } else {
          key = t.categoryId
          label = 'Uncategorized'
          color = '#6B7280'
        }
      } else {
        if (category) {
          key = category.id
          label = category.name
          color = category.color || '#6B7280'
        } else {
          key = t.categoryId
          label = 'Uncategorized'
          color = '#6B7280'
        }
      }

      const monthlyAmount = Math.abs(getTransactionMonthlyAmount(t as Transaction))
      const existing = totals.get(key)
      if (existing) {
        existing.value += monthlyAmount
      } else {
        totals.set(key, { label, value: monthlyAmount, color })
      }
    })

    return Array.from(totals.values())
  }

  const getDailySpending = (accountIds: string[], endDateStr: string, monthCount: number) => {
    const days = []
    const endDate = new Date(endDateStr)
    const startDate = new Date(endDate.getFullYear(), endDate.getMonth() - monthCount, endDate.getDate())

    const current = new Date(startDate)
    while (current <= endDate) {
      const dateStr = current.toISOString().split('T')[0]

      const dayHistory = history.filter(h => {
        const hDate = new Date(h.date)
        return hDate.toISOString().split('T')[0] === dateStr &&
               (h.type === 'expense' || h.type === 'administrative') &&
               accountIds.includes(h.accountId) &&
               !h.isExcluded
      })

      const dayTotal = dayHistory.reduce((sum, h) => sum + Math.abs(h.amount), 0)

      days.push({
        label: current.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        value: dayTotal,
        date: new Date(current)
      })

      current.setDate(current.getDate() + 1)
    }

    return days
  }

  // Cumulative spending by day-of-month for the anchor month plus N prior
  // months. The "current" month and day come from the forecast start date.
  const getMonthCompareSeries = (prevMonthCount: number): MonthSeries[] => {
    const anchor = createSafeDate(chartStartDate)
    const monthLabel = (y: number, m: number) =>
      new Date(y, m).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    const daysInMonth = (y: number, m: number) => new Date(y, m + 1, 0).getDate()

    const dailyTotals = new Map<string, number>()
    history.forEach(h => {
      if (h.isExcluded) return
      // Like-for-like with the Budget page's Spent total: expenses only, no
      // transfers (a credit-card payment would double-count otherwise).
      if (h.type !== 'expense' || h.isTransfer) return
      const key = formatDateForStorage(new Date(h.date))
      dailyTotals.set(key, (dailyTotals.get(key) || 0) + Math.abs(h.amount))
    })

    const cumulative = (y: number, m: number, upToDay?: number): number[] => {
      const dim = daysInMonth(y, m)
      const n = upToDay !== undefined ? Math.min(upToDay, dim) : dim
      const arr: number[] = []
      let sum = 0
      for (let d = 1; d <= n; d++) {
        sum += dailyTotals.get(formatDateForStorage(new Date(y, m, d))) || 0
        arr.push(sum)
      }
      return arr
    }

    const series: MonthSeries[] = []
    for (let k = prevMonthCount; k >= 1; k--) {
      const ref = new Date(anchor.getFullYear(), anchor.getMonth() - k, 1)
      series.push({
        label: monthLabel(ref.getFullYear(), ref.getMonth()),
        values: cumulative(ref.getFullYear(), ref.getMonth()),
        isCurrent: false,
      })
    }
    series.push({
      label: `${monthLabel(anchor.getFullYear(), anchor.getMonth())} (current)`,
      values: cumulative(anchor.getFullYear(), anchor.getMonth(), anchor.getDate()),
      isCurrent: true,
    })
    return series
  }

  const maxHistoryDate = history.length > 0
    ? formatDateForStorage(new Date(Math.max(...history.map(h => new Date(h.date).getTime()))))
    : formatDateForStorage(new Date())

  const accountTypeColors: Record<string, string> = {
    checking: '#3B82F6',
    savings: '#10B981',
    credit: '#F59E0B',
    investment: '#8B5CF6'
  }

  const getAccountBalances = () => {
    return accounts.map(account => ({
      label: account.name,
      value: account.currentBalance,
      color: accountTypeColors[account.type] || '#6B7280'
    }))
  }

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="text-gray-500">Loading dashboard...</div>
      </div>
    )
  }

  const totalBalance = accounts.reduce((sum, account) => sum + account.currentBalance, 0)

  const renderCardContent = (id: CardId): React.ReactNode => {
    switch (id) {
      case 'totalBalance':
        return (
          <div className="card">
            <h3 className="text-lg font-medium text-gray-900 mb-2">Total Balance</h3>
            <p className="text-3xl font-bold text-blue-600">${totalBalance.toFixed(2)}</p>
            <p className="text-sm text-gray-500 mt-1">Across all accounts</p>
          </div>
        )

      case 'lowestBalance':
        return (
          <div className="card">
            <h3 className="text-lg font-medium text-gray-900 mb-2">Lowest Balance</h3>
            {(() => {
              const monitored = accounts.filter(a => a.includeInLowBalanceAnalysis)
              if (monitored.length === 0) {
                return <p className="text-sm text-gray-500 mt-1">No accounts monitored for low balance</p>
              }
              let minTotal = Infinity
              let minDate = new Date()
              unfilteredForecasts.forEach(f => {
                const dailyTotal = monitored.reduce((sum, acc) => {
                  const ab = f.accountBalances.find(b => b.accountId === acc.id)
                  return sum + (ab?.balance || 0)
                }, 0)
                if (dailyTotal < minTotal) {
                  minTotal = dailyTotal
                  minDate = f.date
                }
              })
              if (minTotal === Infinity) {
                minTotal = monitored.reduce((sum, a) => sum + a.currentBalance, 0)
                minDate = new Date()
              }
              return (
                <>
                  <p className={`text-3xl font-bold ${minTotal >= 0 ? 'text-blue-600' : 'text-red-600'}`}>
                    ${minTotal.toFixed(2)}
                  </p>
                  <p className="text-sm text-gray-500 mt-1">
                    {monitored.length} monitored account{monitored.length === 1 ? '' : 's'} &middot; {minDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                  </p>
                </>
              )
            })()}
          </div>
        )

      case 'cashOnHand':
        return (
          <div className="card">
            <h3 className="text-lg font-medium text-gray-900 mb-2">Cash on Hand</h3>
            {(() => {
              const cashAccounts = accounts.filter(a => isCashAccount(a))
              if (cashAccounts.length === 0) {
                return (
                  <p className="text-sm text-gray-500 mt-1">
                    No accounts count as cash on hand — enable it in Setup &rarr; Accounts.
                  </p>
                )
              }
              const floorStart = createSafeDate(forecastStartDate)
              const today = unfilteredForecasts[0]
              if (!today) {
                return <p className="text-sm text-gray-500 mt-1">No forecast data yet</p>
              }
              const todayCash = cashOnHandAt(accounts, today.accountBalances, today.date, floorStart)
              let minCash = Infinity
              let minCashDate = today.date
              unfilteredForecasts.forEach(f => {
                const c = cashOnHandAt(accounts, f.accountBalances, f.date, floorStart)
                if (c < minCash) {
                  minCash = c
                  minCashDate = f.date
                }
              })
              return (
                <>
                  <p className={`text-3xl font-bold ${todayCash >= 0 ? 'text-blue-600' : 'text-red-600'}`}>
                    ${todayCash.toFixed(2)}
                  </p>
                  <p className="text-sm text-gray-500 mt-1">
                    Lowest ahead: ${minCash.toFixed(2)} on {minCashDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                  </p>
                  <div className="flex flex-wrap gap-2 mt-3">
                    {cashAccounts.map(a => {
                      const bal = today.accountBalances.find(b => b.accountId === a.id)?.balance ?? 0
                      const floor = floorAt(a, today.date, floorStart) ?? 0
                      const net = bal - floor
                      return (
                        <span
                          key={a.id}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-gray-100 text-xs text-gray-700"
                          title={floor ? `${a.name} minimum $${floor.toFixed(2)}` : a.name}
                        >
                          <span className="font-medium">{a.name}</span>
                          <span className={net >= 0 ? 'text-green-600' : 'text-amber-600'}>
                            {net >= 0 ? '+' : '−'}${Math.abs(net).toFixed(2)}
                          </span>
                        </span>
                      )
                    })}
                  </div>
                </>
              )
            })()}
          </div>
        )

      case 'spendingByCategory':
        return (
          <div className="card">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-medium text-gray-900">Spending by Category</h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setSpendingExpanded(v => !v)}
                  className="px-3 py-1 text-xs rounded-md bg-gray-100 text-gray-600 hover:bg-gray-200 transition-colors"
                >
                  {spendingExpanded ? 'Hide Details' : 'Show Details'}
                </button>
                <div className="flex bg-gray-100 rounded-lg p-0.5">
                  <button
                    onClick={() => setSpendingCategoryMode('parent')}
                    className={`px-3 py-1 text-xs rounded-md transition-colors ${
                      spendingCategoryMode === 'parent'
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    Broad
                  </button>
                  <button
                    onClick={() => setSpendingCategoryMode('child')}
                    className={`px-3 py-1 text-xs rounded-md transition-colors ${
                      spendingCategoryMode === 'child'
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    Narrow
                  </button>
                </div>
              </div>
            </div>
            <AnalyticsWidget
              title=""
              type="pie"
              data={getSpendingByCategory()}
              showLegend={spendingExpanded}
            />
          </div>
        )

      case 'accountBalances':
        return (
          <div className="card">
            <AnalyticsWidget
              title="Account Balances"
              type="bar"
              data={getAccountBalances().filter(d => barChartSelectedIds.length === 0 || barChartSelectedIds.includes(accounts.find(a => a.name === d.label)?.id || ''))}
            />
            <div className="mt-4 pt-3 border-t border-gray-200">
              <label className="flex items-center gap-2 cursor-pointer select-none mb-2">
                <input
                  type="checkbox"
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  checked={barChartSelectedIds.length === accounts.length && accounts.length > 0}
                  onChange={e => {
                    if (e.target.checked) {
                      setBarChartSelectedIds(accounts.map(a => a.id))
                    } else {
                      setBarChartSelectedIds([])
                    }
                  }}
                />
                <span className="text-sm font-medium text-gray-700">Select All</span>
              </label>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {accounts.map(a => (
                  <label key={a.id} className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      checked={barChartSelectedIds.includes(a.id)}
                      onChange={e => {
                        if (e.target.checked) {
                          setBarChartSelectedIds(prev => [...prev, a.id])
                        } else {
                          setBarChartSelectedIds(prev => prev.filter(id => id !== a.id))
                        }
                      }}
                    />
                    <span className="text-xs text-gray-700">{a.name}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )

      case 'lowBalanceAlerts':
        return (
          <div className="card">
            <h3 className="text-lg font-medium text-gray-900 mb-4">Low Balance Alerts</h3>
            <div className="space-y-3">
              {lowBalanceAnalysis.length > 0 ? (
                lowBalanceAnalysis.map(analysis => {
                  const lowest = analysis.overallLowest
                  const isBelowFloor = analysis.alertType === 'belowFloor'
                  const isNegative = !isBelowFloor && lowest.balance < 0
                  const isFirstNegative = analysis.alertType === 'firstNegative'
                  const rowClass = isBelowFloor
                    ? 'bg-amber-50 border-amber-200'
                    : isNegative ? 'bg-red-50 border-red-200' : 'bg-white border-gray-200'
                  const nameClass = isBelowFloor ? 'text-amber-900' : isNegative ? 'text-red-900' : 'text-gray-900'
                  const detailClass = isBelowFloor ? 'text-amber-700' : isNegative ? 'text-red-700' : 'text-gray-600'
                  const balanceClass = isBelowFloor ? 'text-amber-600' : isNegative ? 'text-red-600' : 'text-gray-900'

                  return (
                    <div
                      key={`${analysis.accountId}-${analysis.alertType}`}
                      className={`flex items-center justify-between p-4 border rounded-lg ${rowClass}`}
                    >
                      <div className="flex items-center space-x-3">
                        {isNegative && <div className="w-3 h-3 rounded-full bg-red-500"></div>}
                        {isBelowFloor && <div className="w-3 h-3 rounded-full bg-amber-500"></div>}
                        <div>
                          <p className={`font-medium ${nameClass}`}>
                            {analysis.accountName}
                            {isNegative && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800">
                                {isFirstNegative ? 'First Negative' : 'Critical'}
                              </span>
                            )}
                            {isBelowFloor && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">
                                Below Minimum
                              </span>
                            )}
                          </p>
                          <p className={`text-sm ${detailClass}`}>
                            {isBelowFloor
                              ? `Drops below minimum ($${(analysis.floor ?? 0).toFixed(2)}) on ${formatDateForDisplay(lowest.date)}`
                              : isFirstNegative
                                ? `Balance goes negative on ${formatDateForDisplay(lowest.date)}`
                                : `Balance drops to ${lowest.balance.toFixed(2)} on ${formatDateForDisplay(lowest.date)}`}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className={`font-medium ${balanceClass}`}>
                          ${lowest.balance.toFixed(2)}
                        </p>
                      </div>
                    </div>
                  )
                })
              ) : (
                <div className="text-center py-8 text-gray-500">
                  <p>No low balance alerts</p>
                  <p className="text-sm mt-1">All accounts maintain healthy balances</p>
                </div>
              )}
            </div>
          </div>
        )

      case 'monthCompare': {
        // Total monthly budgeted spending — same definition as the Budget
        // page's "Total Budget" (active expense items, transfers excluded).
        const monthlyBudget = transactions
          .filter((t: any) => t.type === 'expense' && t.isActive && !t.isTransfer)
          .reduce((s: number, t: any) => s + Math.abs(getTransactionMonthlyAmount(t)), 0)
        return (
          <div className="card">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
              <h3 className="text-lg font-medium text-gray-900">Monthly Spending Comparison</h3>
              <div className="flex flex-wrap gap-2 items-center">
                <select
                  className="input text-xs"
                  value={compareMonths}
                  onChange={e => setCompareMonths(Number(e.target.value))}
                >
                  {[1,2,3,6,12].map(m => (
                    <option key={m} value={m}>vs last {m} month{m === 1 ? '' : 's'}</option>
                  ))}
                </select>
              </div>
            </div>
            <MonthCompareChart series={getMonthCompareSeries(compareMonths)} height={320} budget={monthlyBudget} />
          </div>
        )
      }

      case 'balanceForecast': {
        // Header pill: lowest selected balance anywhere in the chart window.
        const selectedSet = new Set(selectedAccountIds)
        let lowVal = Infinity
        let lowName = ''
        let lowDate: Date | null = null
        forecasts.forEach(f => {
          f.accountBalances.forEach(ab => {
            if (selectedSet.has(ab.accountId) && ab.balance < lowVal) {
              lowVal = ab.balance
              lowName = accounts.find(a => a.id === ab.accountId)?.name ?? ''
              lowDate = f.date
            }
          })
        })
        const hasLow = lowDate !== null && isFinite(lowVal)

        return (
          <div className="bg-white rounded-xl shadow-lg ring-2 ring-blue-500/60 overflow-hidden">
            {/* Header band */}
            <div className="bg-gradient-to-r from-blue-600 to-indigo-600 text-white px-6 py-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <svg className="w-6 h-6 text-blue-100 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 17l6-6 4 4 8-8" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7h6v6" />
                </svg>
                <div className="min-w-0">
                  <h3 className="text-xl font-semibold">Balance Forecast</h3>
                  <p className="text-sm text-blue-100">Projected balances from your budget</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 ml-auto">
                  {hasLow && (
                    <span className={`bg-white/15 rounded-full px-3 py-1 text-sm inline-flex items-center gap-1.5 ${lowVal < 0 ? 'text-red-100 font-semibold' : 'text-white'}`}>
                      {lowVal < 0 && <span className="w-2 h-2 rounded-full bg-red-400 inline-block" />}
                      Lowest in view: {lowVal < 0 ? '−' : ''}${Math.abs(lowVal).toFixed(2)} · {lowName} · {lowDate!.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                  )}
                  <input
                    type="date"
                    className="text-xs text-gray-900 bg-white border-0 rounded-md px-2 py-1 focus:outline-none focus:ring-2 focus:ring-white/60"
                    value={chartStartDate}
                    min={chartStartDate}
                    onChange={e => setChartStartDate(e.target.value)}
                  />
                  <select
                    className="text-xs text-gray-900 bg-white border-0 rounded-md px-2 py-1 focus:outline-none focus:ring-2 focus:ring-white/60"
                    value={chartMonths}
                    onChange={e => setChartMonths(Number(e.target.value))}
                  >
                    {[1,2,3,6,12,18,24,36,48,60].map(m => (
                      <option key={m} value={m}>{m} month{m === 1 ? '' : 's'}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="p-6">

            {/* Account presets */}
            <div className="flex flex-wrap gap-2 mb-3">
              {(['checking', 'savings', 'credit'] as const).map(type => {
                const typeIds = accounts.filter(a => a.type === type).map(a => a.id)
                const allSelected = typeIds.length > 0 && typeIds.every(id => selectedAccountIds.includes(id))
                return (
                  <button
                    key={type}
                    type="button"
                    className={`px-2 py-1 text-xs rounded border ${
                      allSelected
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                    onClick={() => {
                      if (allSelected) {
                        setSelectedAccountIds(selectedAccountIds.filter(id => !typeIds.includes(id)))
                      } else {
                        const merged = Array.from(new Set([...selectedAccountIds, ...typeIds]))
                        setSelectedAccountIds(merged)
                      }
                    }}
                  >
                    All {type.charAt(0).toUpperCase() + type.slice(1)}
                  </button>
                )
              })}
            </div>

            {/* Per-account checkboxes */}
            <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3">
              {accounts.map(a => (
                <label key={a.id} className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    checked={selectedAccountIds.includes(a.id)}
                    onChange={e => {
                      if (e.target.checked) {
                        setSelectedAccountIds([...selectedAccountIds, a.id])
                      } else {
                        setSelectedAccountIds(selectedAccountIds.filter(id => id !== a.id))
                      }
                    }}
                  />
                  <span className="text-xs text-gray-700">{a.name}</span>
                </label>
              ))}
            </div>

            {/* Forecast preset + series toggles */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-1">
              <div className="flex bg-gray-100 rounded-lg p-0.5">
                {([
                  ['all', 'All'],
                  ['essentials', 'Essentials only'],
                  ['recurring', 'Recurring only'],
                ] as const).map(([p, label]) => (
                  <button
                    key={p}
                    onClick={() => selectForecastPreset(p)}
                    className={`px-3 py-1 text-xs rounded-md transition-colors ${
                      forecastPreset === p
                        ? 'bg-white text-gray-900 shadow-sm'
                        : 'text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  checked={showCashOnHand}
                  onChange={e => toggleCashOnHand(e.target.checked)}
                />
                <span className="text-xs text-gray-700">Show cash on hand</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  checked={showFloors}
                  onChange={e => toggleFloors(e.target.checked)}
                />
                <span className="text-xs text-gray-700">Show minimums</span>
              </label>
            </div>
            <p className="text-xs text-gray-500 mb-3">Filters change the chart only — Low Balance Alerts always use your full plan.</p>

            <BalanceForecastChart
              data={forecasts}
              accounts={accounts}
              selectedAccountIds={selectedAccountIds}
              forecastStart={createSafeDate(forecastStartDate)}
              forecastTxns={forecastTxns}
              height={320}
              showFloors={showFloors}
              showCashOnHand={showCashOnHand}
              onOpenInForecast={ymd => navigate(`/forecast?focus=${ymd}`)}
            />
            </div>
          </div>
        )
      }

      case 'spendingTrend':
        return (
          <div className="card">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
              <h3 className="text-lg font-medium text-gray-900">Historical Spending Trend</h3>
              <div className="flex flex-wrap gap-2 items-center">
                <input
                  type="date"
                  className="input text-xs"
                  value={trendEndDate}
                  max={maxHistoryDate}
                  onChange={e => setTrendEndDate(e.target.value)}
                />
                <select
                  className="input text-xs"
                  value={trendMonths}
                  onChange={e => setTrendMonths(Number(e.target.value))}
                >
                  {[1,2,3,6,12,18,24,36,48,60].map(m => (
                    <option key={m} value={m}>{m} month{m === 1 ? '' : 's'}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Account presets */}
            <div className="flex flex-wrap gap-2 mb-3">
              {(['checking', 'savings', 'credit'] as const).map(type => {
                const typeIds = accounts.filter(a => a.type === type).map(a => a.id)
                const allSelected = typeIds.length > 0 && typeIds.every(id => trendSelectedAccountIds.includes(id))
                return (
                  <button
                    key={type}
                    type="button"
                    className={`px-2 py-1 text-xs rounded border ${
                      allSelected
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                    onClick={() => {
                      if (allSelected) {
                        setTrendSelectedAccountIds(trendSelectedAccountIds.filter(id => !typeIds.includes(id)))
                      } else {
                        const merged = Array.from(new Set([...trendSelectedAccountIds, ...typeIds]))
                        setTrendSelectedAccountIds(merged)
                      }
                    }}
                  >
                    All {type.charAt(0).toUpperCase() + type.slice(1)}
                  </button>
                )
              })}
            </div>

            {/* Per-account checkboxes */}
            <div className="flex flex-wrap gap-x-4 gap-y-1 mb-4">
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  checked={trendSelectedAccountIds.length === accounts.length && accounts.length > 0}
                  onChange={e => {
                    if (e.target.checked) {
                      setTrendSelectedAccountIds(accounts.map(a => a.id))
                    } else {
                      setTrendSelectedAccountIds([])
                    }
                  }}
                />
                <span className="text-sm font-medium text-gray-700">Select All</span>
              </label>
              {accounts.map(a => (
                <label key={a.id} className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    checked={trendSelectedAccountIds.includes(a.id)}
                    onChange={e => {
                      if (e.target.checked) {
                        setTrendSelectedAccountIds(prev => [...prev, a.id])
                      } else {
                        setTrendSelectedAccountIds(prev => prev.filter(id => id !== a.id))
                      }
                    }}
                  />
                  <span className="text-xs text-gray-700">{a.name}</span>
                </label>
              ))}
            </div>

            <SpendingTrendChart data={getDailySpending(trendSelectedAccountIds, trendEndDate, trendMonths)} height={320} />
          </div>
        )
    }
  }

  // Group consecutive half-width cards into 2-column rows.
  const visibleLayout = layout.filter(c => !c.hidden)
  const rows: (CardLayout | CardLayout[])[] = []
  for (const card of visibleLayout) {
    if (card.half) {
      const last = rows[rows.length - 1]
      if (Array.isArray(last) && last.length < 2) {
        last.push(card)
      } else {
        rows.push([card])
      }
    } else {
      rows.push(card)
    }
  }

  const customizeWrap = (card: CardLayout) => (
    <div
      key={card.id}
      className={`border-2 border-dashed rounded-lg bg-white overflow-hidden ${
        card.hidden ? 'border-gray-200 opacity-60' : 'border-gray-300'
      }`}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 border-b border-gray-200">
        <span className="text-sm font-medium text-gray-700">
          {CARD_TITLES[card.id]}
          {card.hidden && <span className="ml-2 text-xs text-gray-400">(hidden)</span>}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => moveCard(card.id, -1)}
            disabled={layout.findIndex(c => c.id === card.id) === 0}
            title="Move up"
            className="px-2 py-1 text-xs rounded bg-white border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-40"
          >
            ↑
          </button>
          <button
            onClick={() => moveCard(card.id, 1)}
            disabled={layout.findIndex(c => c.id === card.id) === layout.length - 1}
            title="Move down"
            className="px-2 py-1 text-xs rounded bg-white border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-40"
          >
            ↓
          </button>
          <button
            onClick={() => toggleCardWidth(card.id)}
            title="Toggle width"
            className="px-2 py-1 text-xs rounded bg-white border border-gray-300 text-gray-700 hover:bg-gray-100"
          >
            {card.half ? 'Half width' : 'Full width'}
          </button>
          <button
            onClick={() => toggleCardHidden(card.id)}
            className={`px-2 py-1 text-xs rounded border ${
              card.hidden
                ? 'bg-blue-50 border-blue-300 text-blue-700 hover:bg-blue-100'
                : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-100'
            }`}
          >
            {card.hidden ? 'Show' : 'Hide'}
          </button>
        </div>
      </div>
      <div className="pointer-events-none opacity-40">
        {renderCardContent(card.id)}
      </div>
    </div>
  )

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-gray-600">Overview of your financial forecast and account balances</p>
        </div>
        <button
          onClick={() => setCustomizing(v => !v)}
          className={`px-4 py-2 text-sm font-medium rounded-md self-start sm:self-auto ${
            customizing
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
          }`}
        >
          {customizing ? 'Done' : 'Customize'}
        </button>
      </div>

      {customizing ? (
        <div className="space-y-4">
          <p className="text-sm text-gray-500">
            Reorder cards, choose half or full width, and show or hide them.
            This layout is shared across your {Capacitor.isNativePlatform() ? 'mobile devices' : 'computers'}.
          </p>
          <button
            onClick={() => saveLayout(DEFAULT_LAYOUT.map(c => ({ ...c })))}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-white border border-gray-300 text-gray-700 hover:bg-gray-100"
          >
            Reset to Default Layout
          </button>
          {layout.map(customizeWrap)}
        </div>
      ) : (
        rows.map((row, i) =>
          Array.isArray(row) ? (
            <div key={i} className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {row.map(card => (
                <React.Fragment key={card.id}>{renderCardContent(card.id)}</React.Fragment>
              ))}
            </div>
          ) : (
            <React.Fragment key={row.id}>{renderCardContent(row.id)}</React.Fragment>
          )
        )
      )}
    </div>
  )
}

export default Dashboard
