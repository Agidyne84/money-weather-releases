import { describe, it, expect } from 'vitest'
import {
  generateBalanceForecast,
  generateForecastTransactions,
  generateLowBalanceAnalysis,
} from '../../../client/src/utils/forecastEngine'
import { formatDateForStorage } from '../../../client/src/utils/dateUtils'

const d = (day: number) => new Date(2025, 0, day) // January 2025, local noon-free dates

const account = (over: any = {}): any => ({
  id: 'a1',
  name: 'Checking',
  type: 'checking',
  startingBalance: 0,
  currentBalance: 500,
  includeInLowBalanceAnalysis: false,
  ...over,
})

/** Daily-recurring transaction firing every day from `startDate`. */
const dailyTx = (over: any = {}): any => ({
  id: 't1',
  name: 'Daily',
  amount: -100,
  frequency: { value: 1, unit: 'days' },
  startDate: d(1),
  categoryId: 'c1',
  accountId: 'a1',
  type: 'expense',
  isTransfer: false,
  isActive: true,
  ...over,
})

const balanceOf = (forecast: any, accountId: string): number =>
  forecast.accountBalances.find((ab: any) => ab.accountId === accountId)?.balance ?? 0

describe('generateBalanceForecast', () => {
  it('credits the destination account of a transfer', () => {
    const accounts = [account(), account({ id: 'a2', name: 'Savings', type: 'savings', currentBalance: 100 })]
    const tx = dailyTx({ isTransfer: true, transferToAccountId: 'a2' })
    const forecasts = generateBalanceForecast(accounts, [tx], d(1), d(3))
    expect(forecasts).toHaveLength(3)
    // -100/day out of a1, +100/day into a2
    expect(balanceOf(forecasts[2], 'a1')).toBe(200)
    expect(balanceOf(forecasts[2], 'a2')).toBe(400)
  })

  it('skips occurrences covered by a posted history key', () => {
    const accounts = [account()]
    const postedKeys = new Set(['t1|2025-01-02'])
    const forecasts = generateBalanceForecast(accounts, [dailyTx()], d(1), d(3), postedKeys)
    // Jan 2 occurrence suppressed: only two -100s applied
    expect(balanceOf(forecasts[2], 'a1')).toBe(300)
  })

  it('uses a manual-edit override amount in place of the transaction amount', () => {
    const accounts = [account()]
    const history = [{
      transactionId: 't1',
      date: d(2),
      isManualEdit: true,
      isPosted: false,
      amount: -75,
      accountId: 'a1',
    }]
    const forecasts = generateBalanceForecast(accounts, [dailyTx()], d(1), d(3), undefined, history)
    // -100, -75, -100
    expect(balanceOf(forecasts[2], 'a1')).toBe(225)
  })

  it('applies unposted manual one-time history entries', () => {
    const accounts = [account()]
    const history = [{
      id: 'h1',
      transactionId: null,
      date: d(2),
      isPosted: false,
      amount: -40,
      accountId: 'a1',
    }]
    const forecasts = generateBalanceForecast(accounts, [dailyTx()], d(1), d(3), undefined, history)
    // -100, -140, -100
    expect(balanceOf(forecasts[2], 'a1')).toBe(160)
  })

  it('omits recurring transactions and one-time entries excluded by include', () => {
    const accounts = [account()]
    const history = [{
      id: 'h1',
      transactionId: null,
      date: d(2),
      isPosted: false,
      amount: -40,
      accountId: 'a1',
    }]
    const include = (item: any, kind: 'recurring' | 'oneTime') =>
      kind === 'oneTime' ? item.id !== 'h1' : item.id !== 't1'
    const forecasts = generateBalanceForecast(accounts, [dailyTx()], d(1), d(3), undefined, history, include)
    // Everything filtered out → balance never moves
    expect(balanceOf(forecasts[2], 'a1')).toBe(500)
  })
})

describe('generateForecastTransactions', () => {
  it('emits recurring rows and manual_ rows, both filtered by include in buildForecast', () => {
    const accounts = [account()]
    const categories: any[] = [{ id: 'c1', name: 'Food', color: '#fff', sortOrder: 0 }]
    const history = [{
      id: 'h1',
      transactionId: null,
      date: d(2),
      isPosted: false,
      description: 'One-off',
      amount: -40,
      type: 'expense',
      categoryId: 'c1',
      accountId: 'a1',
    }]
    // Window ends at d(4): the generator iterates at noon, so the inclusive
    // end must sit past noon of the last day we expect rows for.
    const txns = generateForecastTransactions([dailyTx()], categories, accounts, d(1), d(4), history)
    expect(txns.filter(t => String(t.id).startsWith('manual_'))).toHaveLength(1)
    expect(txns.filter(t => t.transactionId === 't1').length).toBe(3)
  })
})

describe('generateLowBalanceAnalysis', () => {
  const forecastsFor = (accounts: any[], txs: any[], start: Date, end: Date) =>
    generateBalanceForecast(accounts, txs, start, end)

  it('emits a belowFloor alert at the first date the balance drops below the floor', () => {
    const a = account({ minBalance: 200, includeInLowBalanceAnalysis: true })
    const forecasts = forecastsFor([a], [dailyTx()], d(1), d(3))
    // 500 → 400 (d1), 300 (d2), 200 (d3 — not below). Cross on d2? 300 >= 200 no.
    // Use a bigger drain to cross: amount -350 → d1 150 < 200
    const forecastsCross = forecastsFor([a], [dailyTx({ amount: -350 })], d(1), d(3))
    const alerts = generateLowBalanceAnalysis([a], forecastsCross, d(1))
    const belowFloor = alerts.find(x => x.alertType === 'belowFloor')
    expect(belowFloor).toBeDefined()
    expect(formatDateForStorage(belowFloor!.overallLowest.date)).toBe('2025-01-01')
    expect(belowFloor!.overallLowest.balance).toBe(150)
    expect(belowFloor!.floor).toBe(200)
    // No floor crossing → no belowFloor alert
    const alertsNoCross = generateLowBalanceAnalysis([a], forecasts, d(1))
    expect(alertsNoCross.some(x => x.alertType === 'belowFloor')).toBe(false)
  })

  it('does not emit belowFloor for accounts without a floor', () => {
    const a = account({ includeInLowBalanceAnalysis: true })
    const forecasts = forecastsFor([a], [dailyTx()], d(1), d(3))
    const alerts = generateLowBalanceAnalysis([a], forecasts, d(1))
    expect(alerts.some(x => x.alertType === 'belowFloor')).toBe(false)
    // lowest alert still present
    expect(alerts.some(x => x.alertType === 'lowest')).toBe(true)
  })
})
