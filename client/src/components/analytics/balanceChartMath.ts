// Pure helpers for BalanceForecastChart — series building, marker detection
// and index snapping. Kept free of DB/DOM imports so they unit-test cleanly.
import { Account, BalanceForecast } from '../../types'
import { floorAt, cashOnHandAt } from '../../../../shared/forecast/floor'

export interface AccountChartSeries {
  accountId: string
  name: string
  /** Balance per forecast day (0 when a day has no entry for the account). */
  values: number[]
  /** Floor per day; entries null when the account has no floor that day. */
  floor: (number | null)[]
  hasFloor: boolean
}

export interface ChartSeriesModel {
  days: Date[]
  accounts: AccountChartSeries[]
  /** Cash-on-hand per day — present only when opts.showCashOnHand. */
  cash?: number[]
  yMin: number
  yMax: number
}

/**
 * Build per-account balance + floor series (and optionally cash-on-hand) for
 * the selected accounts, plus the y-domain covering balances, floors, cash
 * and zero. Returns null when no selected account has any balance data.
 */
export function buildChartSeries(
  data: BalanceForecast[],
  accounts: Account[],
  selectedAccountIds: string[],
  forecastStart: Date,
  opts: { showFloors?: boolean; showCashOnHand?: boolean } = {}
): ChartSeriesModel | null {
  const { showFloors = true, showCashOnHand = false } = opts
  const selected = selectedAccountIds
    .map(id => accounts.find(a => a.id === id))
    .filter((a): a is Account => !!a)
  if (!data.length || !selected.length) return null

  const days = data.map(d => d.date)
  const values: number[] = []
  const series: AccountChartSeries[] = selected.map(acc => {
    const vals = data.map(d => d.accountBalances.find(ab => ab.accountId === acc.id)?.balance ?? 0)
    vals.forEach(v => values.push(v))
    const floor = data.map(d => (showFloors ? floorAt(acc, d.date, forecastStart) : null))
    const hasFloor = floor.some(f => f != null)
    if (hasFloor) floor.forEach(f => { if (f != null) values.push(f) })
    return { accountId: acc.id, name: acc.name, values: vals, floor, hasFloor }
  })

  let cash: number[] | undefined
  if (showCashOnHand) {
    cash = data.map(d => cashOnHandAt(accounts, d.accountBalances, d.date, forecastStart))
    cash.forEach(v => values.push(v))
  }

  if (!values.length) return null
  const maxVal = Math.max(...values)
  const minVal = Math.min(...values)
  let yMin = Math.min(minVal, 0)
  let yMax = Math.max(maxVal, 0)
  const pad = (yMax - yMin) * 0.05 || 1
  yMin -= pad
  yMax += pad

  return { days, accounts: series, cash, yMin, yMax }
}

export interface SeriesMarkers {
  /** Index of the minimum value in the series (null when empty). */
  lowestIdx: number | null
  /** First index where value < 0. */
  firstNegativeIdx: number | null
  /** First index where value < that day's floor. */
  firstBelowFloorIdx: number | null
}

export function detectMarkers(values: number[], floor?: (number | null)[]): SeriesMarkers {
  let lowestIdx: number | null = null
  let lowest = Infinity
  let firstNegativeIdx: number | null = null
  let firstBelowFloorIdx: number | null = null
  values.forEach((v, i) => {
    if (v < lowest) {
      lowest = v
      lowestIdx = i
    }
    if (firstNegativeIdx === null && v < 0) firstNegativeIdx = i
    if (firstBelowFloorIdx === null && floor && floor[i] != null && v < (floor[i] as number)) {
      firstBelowFloorIdx = i
    }
  })
  return { lowestIdx, firstNegativeIdx, firstBelowFloorIdx }
}

/** Snap an x pixel position inside the plot to the nearest day index. */
export function nearestIndex(x: number, plotLeft: number, plotWidth: number, count: number): number {
  if (count <= 1 || plotWidth <= 0) return 0
  const i = Math.round(((x - plotLeft) / plotWidth) * (count - 1))
  return Math.min(count - 1, Math.max(0, i))
}

/** X-axis tick indices, ~1 tick per `pxPerTick` pixels of plot width. */
export function xTickIndices(count: number, plotWidth: number, pxPerTick = 90): number[] {
  if (count <= 1) return count === 1 ? [0] : []
  const maxTicks = Math.max(2, Math.floor(plotWidth / pxPerTick))
  const step = Math.max(1, Math.floor((count - 1) / maxTicks))
  const ticks: number[] = [0]
  for (let i = step; i < count - 1; i += step) ticks.push(i)
  if (count - 1 - (ticks[ticks.length - 1] || 0) < step / 2) {
    ticks[ticks.length - 1] = count - 1
  } else {
    ticks.push(count - 1)
  }
  return ticks
}
