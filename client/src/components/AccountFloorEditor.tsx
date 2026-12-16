import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Account, BalanceForecast } from '../types'
import { fetchForecastInputs, buildForecast, ForecastInputs } from '../utils/forecastModel'
import { preferencesApi } from '../services/database'
import { createSafeDate, formatDateForStorage } from '../utils/dateUtils'
import { floorAt } from '../../../shared/forecast/floor'

interface AccountFloorEditorProps {
  account: Account
  minBalance: number | null
  goalBalance: number | null
  goalDate: string | null
  onChange(patch: { minBalance?: number | null; goalBalance?: number | null; goalDate?: string | null }): void
}

const HEIGHT = 200
const M = { l: 46, r: 10, t: 10, b: 24 }

/**
 * Inline floor editor inside the account settings panel: shows the account's
 * forecast balance line against its minimum/goal floor, with draggable handles
 * for the minimum (at the forecast start) and goal (value + date).
 */
const AccountFloorEditor: React.FC<AccountFloorEditorProps> = ({
  account,
  minBalance,
  goalBalance,
  goalDate,
  onChange,
}) => {
  const [months, setMonths] = useState<6 | 12 | 24>(12)
  const [inputs, setInputs] = useState<ForecastInputs | null>(null)
  const [forecastStart, setForecastStart] = useState<Date>(() => new Date())
  const [loading, setLoading] = useState(true)
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const [dragging, setDragging] = useState<'min' | 'goal' | null>(null)
  // Frozen y-domain while a handle is being dragged — otherwise the axis
  // rescales mid-drag and the handle detaches from the pointer.
  const [frozenDomain, setFrozenDomain] = useState<{ yMin: number; yMax: number } | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  // Load forecast inputs once, for the widest window — the months selector
  // just rebuilds over a shorter slice of the same inputs.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const prefs = await preferencesApi.getAll()
        const start = prefs['forecast_start_date'] ? createSafeDate(prefs['forecast_start_date']) : new Date()
        const end = new Date(start)
        end.setMonth(end.getMonth() + 24)
        const ins = await fetchForecastInputs(end)
        if (cancelled) return
        setForecastStart(start)
        setInputs(ins)
      } catch (e) {
        console.error('[AccountFloorEditor] Failed to load forecast:', e)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // True-size rendering: measure the wrapper via callback ref (the wrapper can
  // unmount while loading).
  useEffect(() => {
    if (!wrapEl) return
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width
      if (w) setWidth(w)
    })
    ro.observe(wrapEl)
    setWidth(wrapEl.clientWidth)
    return () => ro.disconnect()
  }, [wrapEl])

  const forecast: BalanceForecast[] = useMemo(() => {
    if (!inputs) return []
    const end = new Date(forecastStart)
    end.setMonth(end.getMonth() + months)
    return buildForecast(inputs, forecastStart, end).forecasts
  }, [inputs, forecastStart, months])

  const days = useMemo(() => forecast.map(f => f.date), [forecast])
  const balances = useMemo(
    () => forecast.map(f => f.accountBalances.find(b => b.accountId === account.id)?.balance ?? 0),
    [forecast, account.id]
  )
  // Floor reflects the in-progress form values, so dragging is instant.
  const floor = useMemo(() => {
    const eff = { ...account, minBalance, goalBalance, goalDate }
    return forecast.map(f => floorAt(eff, f.date, forecastStart))
  }, [forecast, account, minBalance, goalBalance, goalDate, forecastStart])

  const { yMin, yMax } = useMemo(() => {
    const vals = [...balances, ...floor.filter((f): f is number => f != null), 0]
    let lo = Math.min(...vals)
    let hi = Math.max(...vals)
    const pad = (hi - lo) * 0.05 || 1
    lo -= pad
    hi += pad
    return { yMin: lo, yMax: hi }
  }, [balances, floor])

  const viewMin = frozenDomain?.yMin ?? yMin
  const viewMax = frozenDomain?.yMax ?? yMax

  const n = days.length
  const plotW = Math.max(0, width - M.l - M.r)
  const plotH = HEIGHT - M.t - M.b
  const xAt = (i: number) => M.l + (n > 1 ? (i / (n - 1)) * plotW : 0)
  const yAt = (v: number) => M.t + plotH * (1 - (v - viewMin) / (viewMax - viewMin || 1))
  const yToVal = (clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return 0
    const t = Math.min(Math.max((clientY - rect.top - M.t) / plotH, 0), 1)
    return viewMax - t * (viewMax - viewMin)
  }
  const xToIdx = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || n <= 1) return 0
    const f = (clientX - rect.left - M.l) / plotW
    return Math.min(n - 1, Math.max(0, Math.round(f * (n - 1))))
  }
  const snap10 = (v: number) => Math.round(v / 10) * 10

  const fmt = (v: number) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${v.toFixed(0)}`)
  const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

  const balPath = balances.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ')
  const floorPath = floor
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v ?? 0).toFixed(1)}`)
    .join(' ')

  // Shaded regions where the balance dips below the floor.
  const dips: string[] = []
  let run: number[] = []
  const flush = () => {
    if (run.length) {
      const top = run.map(i => `${xAt(i).toFixed(1)},${yAt(floor[i] as number).toFixed(1)}`)
      const bot = run.slice().reverse().map(i => `${xAt(i).toFixed(1)},${yAt(balances[i]).toFixed(1)}`)
      dips.push(`${top.join(' ')} ${bot.join(' ')}`)
      run = []
    }
  }
  floor.forEach((f, i) => {
    if (f != null && balances[i] < f) run.push(i)
    else flush()
  })
  flush()

  const belowCount = floor.reduce<number>((c, f, i) => (f != null && balances[i] < f ? c + 1 : c), 0)
  const firstBelow = floor.findIndex((f, i) => f != null && balances[i] < f)

  const goalIdx = goalDate ? days.findIndex(d => formatDateForStorage(d) >= goalDate) : -1

  const beginDrag = (which: 'min' | 'goal') => (e: React.PointerEvent<SVGCircleElement | SVGRectElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    setFrozenDomain({ yMin: viewMin, yMax: viewMax })
    setDragging(which)
  }
  const onMinMove = (e: React.PointerEvent) => {
    if (dragging !== 'min') return
    onChange({ minBalance: snap10(yToVal(e.clientY)) })
  }
  const onGoalMove = (e: React.PointerEvent) => {
    if (dragging !== 'goal' || n <= 1) return
    const i = Math.max(1, xToIdx(e.clientX)) // goal must stay after the start
    onChange({ goalBalance: snap10(yToVal(e.clientY)), goalDate: formatDateForStorage(days[i]) })
  }
  const endDrag = () => {
    setDragging(null)
    setFrozenDomain(null)
  }

  const setMinimumDefault = () => {
    const v = account.type === 'credit' ? 0 : Math.max(0, Math.floor((account.currentBalance * 0.1) / 10) * 10)
    onChange({ minBalance: v })
  }
  const addGoal = () => {
    if (minBalance == null || n === 0) return
    onChange({ goalBalance: minBalance, goalDate: formatDateForStorage(days[n - 1]) })
  }

  const yTicks = useMemo(() => {
    const ticks: number[] = []
    const count = 5
    for (let i = 0; i < count; i++) ticks.push(viewMin + ((viewMax - viewMin) * i) / (count - 1))
    return ticks
  }, [viewMin, viewMax])

  const xTicks = useMemo(() => {
    if (n <= 1) return [0]
    const count = Math.min(6, n)
    const idxs = new Set<number>()
    for (let i = 0; i < count; i++) idxs.add(Math.round((i * (n - 1)) / (count - 1)))
    return [...idxs]
  }, [n])

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          {minBalance == null && (
            <button type="button" className="btn-secondary text-xs" onClick={setMinimumDefault}>
              Set minimum
            </button>
          )}
          {minBalance != null && (goalBalance == null || !goalDate) && (
            <button type="button" className="btn-secondary text-xs" onClick={addGoal}>
              Add goal
            </button>
          )}
        </div>
        <div className="flex bg-gray-100 rounded-lg p-0.5">
          {([6, 12, 24] as const).map(mo => (
            <button
              key={mo}
              type="button"
              onClick={() => setMonths(mo)}
              className={`px-2.5 py-0.5 text-xs rounded-md transition-colors ${
                months === mo ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              {mo} mo
            </button>
          ))}
        </div>
      </div>

      <div ref={setWrapEl} className="w-full">
        {loading ? (
          <div className="flex items-center justify-center h-32 text-sm text-gray-400">Loading forecast…</div>
        ) : n === 0 ? (
          <div className="flex items-center justify-center h-32 text-sm text-gray-400">No forecast data</div>
        ) : width > 0 ? (
          <svg ref={svgRef} width={width} height={HEIGHT} className="block select-none">
            {/* y grid + labels */}
            {yTicks.map((v, i) => (
              <g key={i}>
                <line x1={M.l} x2={width - M.r} y1={yAt(v)} y2={yAt(v)} stroke="#E5E7EB" strokeWidth={1} />
                <text x={M.l - 6} y={yAt(v) + 3} textAnchor="end" fontSize={10} fill="#9CA3AF">
                  {fmt(v)}
                </text>
              </g>
            ))}
            {/* x labels */}
            {xTicks.map(i => (
              <text
                key={i}
                x={xAt(i)}
                y={HEIGHT - 6}
                textAnchor="middle"
                fontSize={10}
                fill="#9CA3AF"
              >
                {days[i].toLocaleDateString('en-US', { month: 'short', year: '2-digit' })}
              </text>
            ))}
            {/* zero line */}
            {viewMin < 0 && viewMax > 0 && (
              <line x1={M.l} x2={width - M.r} y1={yAt(0)} y2={yAt(0)} stroke="#9CA3AF" strokeWidth={1} strokeDasharray="2,2" />
            )}
            {/* below-floor shading */}
            {dips.map((pts, i) => (
              <polygon key={i} points={pts} fill="#DC2626" opacity={0.12} />
            ))}
            {/* floor line */}
            {floor.some(f => f != null) && (
              <path d={floorPath} fill="none" stroke="#D97706" strokeWidth={1.5} strokeDasharray="6,4" />
            )}
            {/* balance line */}
            <path d={balPath} fill="none" stroke="#3B82F6" strokeWidth={2} />

            {/* min handle at the forecast start */}
            {minBalance != null && n > 0 && (
              <g>
                <circle
                  cx={xAt(0)}
                  cy={yAt(minBalance)}
                  r={12}
                  fill="transparent"
                  style={{ touchAction: 'none', cursor: 'ns-resize' }}
                  onPointerDown={beginDrag('min')}
                  onPointerMove={onMinMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={endDrag}
                />
                <circle
                  cx={xAt(0)}
                  cy={yAt(minBalance)}
                  r={5}
                  fill="#D97706"
                  stroke="#fff"
                  strokeWidth={2}
                  pointerEvents="none"
                />
              </g>
            )}

            {/* goal handle (drag vertically for amount, horizontally for date) */}
            {minBalance != null && goalBalance != null && goalIdx >= 0 && (
              <g>
                <circle
                  cx={xAt(goalIdx)}
                  cy={yAt(goalBalance)}
                  r={12}
                  fill="transparent"
                  style={{ touchAction: 'none', cursor: 'move' }}
                  onPointerDown={beginDrag('goal')}
                  onPointerMove={onGoalMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={endDrag}
                />
                <rect
                  x={xAt(goalIdx) - 5}
                  y={yAt(goalBalance) - 5}
                  width={10}
                  height={10}
                  transform={`rotate(45 ${xAt(goalIdx)} ${yAt(goalBalance)})`}
                  fill="#D97706"
                  stroke="#fff"
                  strokeWidth={2}
                  pointerEvents="none"
                />
              </g>
            )}
          </svg>
        ) : null}
      </div>

      {!loading && n > 0 && (
        <p className={`text-xs mt-2 ${belowCount > 0 ? 'text-amber-600' : 'text-green-600'}`}>
          {belowCount > 0
            ? `Dips below your minimum on ${belowCount} day${belowCount === 1 ? '' : 's'}, first on ${fmtDate(days[firstBelow])}`
            : 'Stays above your minimum for the whole window'}
        </p>
      )}
    </div>
  )
}

export default AccountFloorEditor
