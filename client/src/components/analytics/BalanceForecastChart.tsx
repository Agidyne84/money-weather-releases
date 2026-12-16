import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Account, BalanceForecast, ForecastTransaction } from '../../types'
import { formatDateForStorage } from '../../utils/dateUtils'
import { buildChartSeries, detectMarkers, nearestIndex, xTickIndices } from './balanceChartMath'

interface Props {
  data: BalanceForecast[]
  accounts: Account[]
  selectedAccountIds: string[]
  forecastStart: Date
  forecastTxns?: ForecastTransaction[]
  height?: number
  showFloors?: boolean
  showCashOnHand?: boolean
  onOpenInForecast?: (ymd: string) => void
}

const COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16']
const CASH_COLOR = '#111827'
const NEGATIVE_COLOR = '#DC2626'
const BELOW_FLOOR_COLOR = '#D97706'

const PL = 56, PR = 16, PT = 16, PB = 40

const MARKER_KIND_LABEL: Record<string, string> = {
  lowest: 'Lowest',
  firstNegative: 'First negative',
  firstBelowFloor: 'First below minimum',
}

interface Marker {
  key: string
  accountId: string
  accountName: string
  idx: number
  kind: 'lowest' | 'firstNegative' | 'firstBelowFloor'
  color: string
}

interface MarkerTip {
  x: number
  y: number
  name: string
  kind: string
  date: Date
  balance: number
}

const BalanceForecastChart: React.FC<Props> = ({
  data,
  accounts,
  selectedAccountIds,
  forecastStart,
  forecastTxns,
  height = 320,
  showFloors = true,
  showCashOnHand = false,
  onOpenInForecast,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null)
  const [markerTip, setMarkerTip] = useState<MarkerTip | null>(null)

  // True-size rendering: measure the wrapper and re-render on resize. Keyed on
  // the element (callback ref) because the wrapper unmounts during empty states.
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

  const model = useMemo(
    () => buildChartSeries(data, accounts, selectedAccountIds, forecastStart, { showFloors, showCashOnHand }),
    [data, accounts, selectedAccountIds, forecastStart, showFloors, showCashOnHand]
  )

  const colorFor = (id: string) => COLORS[selectedAccountIds.indexOf(id) % COLORS.length]
  const fmt = (n: number) => (Math.abs(n) >= 1000 ? `$${(n / 1000).toFixed(1)}k` : `$${n.toFixed(0)}`)
  const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  const fmtSigned = (n: number) => `${n >= 0 ? '+' : '−'}$${Math.abs(n).toFixed(2)}`

  // Clear the pinned tooltip when tapping outside the chart.
  useEffect(() => {
    if (pinnedIdx === null) return
    const onDocPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPinnedIdx(null)
      }
    }
    document.addEventListener('pointerdown', onDocPointerDown)
    return () => document.removeEventListener('pointerdown', onDocPointerDown)
  }, [pinnedIdx])

  const markers: Marker[] = useMemo(() => {
    if (!model) return []
    return model.accounts.flatMap(s => {
      const m = detectMarkers(s.values, showFloors ? s.floor : undefined)
      const list: Marker[] = []
      if (m.lowestIdx !== null) {
        // Merge flags that land on the lowest day: precedence red > amber > account color.
        let kind: Marker['kind'] = 'lowest'
        let color = colorFor(s.accountId)
        if (m.firstNegativeIdx === m.lowestIdx) {
          kind = 'firstNegative'
          color = NEGATIVE_COLOR
        } else if (m.firstBelowFloorIdx === m.lowestIdx) {
          kind = 'firstBelowFloor'
          color = BELOW_FLOOR_COLOR
        }
        list.push({ key: `${s.accountId}-lowest`, accountId: s.accountId, accountName: s.name, idx: m.lowestIdx, kind, color })
      }
      if (m.firstNegativeIdx !== null && m.firstNegativeIdx !== m.lowestIdx) {
        list.push({ key: `${s.accountId}-neg`, accountId: s.accountId, accountName: s.name, idx: m.firstNegativeIdx, kind: 'firstNegative', color: NEGATIVE_COLOR })
      }
      if (m.firstBelowFloorIdx !== null && m.firstBelowFloorIdx !== m.lowestIdx && m.firstBelowFloorIdx !== m.firstNegativeIdx) {
        list.push({ key: `${s.accountId}-floor`, accountId: s.accountId, accountName: s.name, idx: m.firstBelowFloorIdx, kind: 'firstBelowFloor', color: BELOW_FLOOR_COLOR })
      }
      return list
    })
  }, [model, showFloors, selectedAccountIds])

  if (!data.length || !selectedAccountIds.length) {
    return <div className="h-64 flex items-center justify-center bg-gray-50 rounded-lg"><p className="text-gray-500">No forecast data</p></div>
  }
  if (!model) {
    return <div className="h-64 flex items-center justify-center bg-gray-50 rounded-lg"><p className="text-gray-500">No data for selected accounts</p></div>
  }

  const W = width
  const H = height
  const pw = Math.max(0, W - PL - PR)
  const ph = H - PT - PB
  const yRange = model.yMax - model.yMin || 1
  const days = model.days
  const xFor = (i: number) => PL + (days.length > 1 ? (i / (days.length - 1)) * pw : pw / 2)
  const yFor = (v: number) => PT + ph - ((v - model.yMin) / yRange) * ph
  const plotBottom = H - PB

  const ticks = xTickIndices(days.length, pw)
  const yTicks = Array.from({ length: 6 }, (_, i) => model.yMin + i * (yRange / 5))

  const indexFromEvent = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return 0
    return nearestIndex(e.clientX - rect.left, PL, pw, days.length)
  }

  const rawActive = pinnedIdx ?? hoverIdx
  const activeIdx = rawActive !== null && rawActive < days.length ? rawActive : null
  const activeDay = activeIdx !== null ? days[activeIdx] : null
  const activeYmd = activeDay ? formatDateForStorage(activeDay) : null
  const activeTxns = activeYmd
    ? (forecastTxns || []).filter(t => formatDateForStorage(t.date) === activeYmd)
    : []

  const showMarkerTip = (m: Marker) => {
    setMarkerTip({
      x: xFor(m.idx),
      y: yFor(model.accounts.find(s => s.accountId === m.accountId)?.values[m.idx] ?? 0),
      name: m.accountName,
      kind: MARKER_KIND_LABEL[m.kind],
      date: days[m.idx],
      balance: model.accounts.find(s => s.accountId === m.accountId)?.values[m.idx] ?? 0,
    })
  }

  return (
    <div className="w-full">
      {/* Legend */}
      <div className="flex flex-wrap gap-4 mb-2">
        {selectedAccountIds.map(id => {
          const a = accounts.find(ac => ac.id === id)
          return a ? (
            <div key={id} className="flex items-center gap-1.5">
              <span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: colorFor(id) }} />
              <span className="text-xs text-gray-700">{a.name}</span>
            </div>
          ) : null
        })}
        {showCashOnHand && (
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: CASH_COLOR }} />
            <span className="text-xs text-gray-700">Cash on hand</span>
          </div>
        )}
      </div>

      <div ref={el => { wrapRef.current = el; setWrapEl(el) }} className="relative" style={{ height }}>
        {W > 0 && (
          <>
            <svg
              ref={svgRef}
              width={W}
              height={H}
              className="block"
              onPointerMove={e => {
                if (e.pointerType !== 'mouse') return
                setHoverIdx(indexFromEvent(e))
              }}
              onPointerLeave={() => setHoverIdx(null)}
              onPointerDown={e => {
                const idx = indexFromEvent(e)
                setPinnedIdx(prev => (prev === idx ? null : idx))
              }}
            >
              {/* Y grid + labels */}
              {yTicks.map((t, i) => (
                <g key={`y${i}`}>
                  <line x1={PL} y1={yFor(t)} x2={W - PR} y2={yFor(t)} stroke="#E5E7EB" strokeWidth="1" />
                  <text x={PL - 6} y={yFor(t)} textAnchor="end" dominantBaseline="middle" fontSize={12} fill="#6B7280">{fmt(t)}</text>
                </g>
              ))}
              {/* Zero line */}
              <line x1={PL} y1={yFor(0)} x2={W - PR} y2={yFor(0)} stroke="#9CA3AF" strokeWidth="1.5" strokeDasharray="6,4" />
              {/* X grid + labels */}
              {ticks.map(i => (
                <g key={`x${i}`}>
                  <line x1={xFor(i)} y1={PT} x2={xFor(i)} y2={plotBottom} stroke="#E5E7EB" strokeWidth="1" />
                  <text x={xFor(i)} y={H - PB + 16} textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'} fontSize={11} fill="#6B7280">
                    {days[i].toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </text>
                </g>
              ))}
              {/* Floor shading + dashed floor lines */}
              {showFloors && model.accounts.map(s => {
                if (!s.hasFloor) return null
                const pts: string[] = []
                s.floor.forEach((f, i) => {
                  if (f != null) pts.push(`${xFor(i)},${yFor(f)}`)
                })
                if (pts.length < 2) return null
                const firstIdx = s.floor.findIndex(f => f != null)
                let lastIdx = -1
                s.floor.forEach((f, i) => { if (f != null) lastIdx = i })
                const area = `${pts.join(' ')} ${xFor(lastIdx)},${plotBottom} ${xFor(firstIdx)},${plotBottom}`
                return (
                  <g key={`floor-${s.accountId}`}>
                    <polygon points={area} fill={colorFor(s.accountId)} opacity={0.07} stroke="none" />
                    <polyline points={pts.join(' ')} fill="none" stroke={colorFor(s.accountId)} strokeWidth="1.5" strokeDasharray="6,4" opacity={0.8} />
                  </g>
                )
              })}
              {/* Balance lines */}
              {model.accounts.map(s => {
                const pts = s.values.map((v, i) => `${xFor(i)},${yFor(v)}`).join(' ')
                return <polyline key={s.accountId} points={pts} fill="none" stroke={colorFor(s.accountId)} strokeWidth="2" />
              })}
              {/* Cash on hand */}
              {model.cash && (
                <polyline
                  points={model.cash.map((v, i) => `${xFor(i)},${yFor(v)}`).join(' ')}
                  fill="none" stroke={CASH_COLOR} strokeWidth="3"
                />
              )}
              {/* Crosshair */}
              {activeIdx !== null && (
                <g>
                  <line x1={xFor(activeIdx)} y1={PT} x2={xFor(activeIdx)} y2={plotBottom} stroke="#6B7280" strokeWidth="1" strokeDasharray="3,3" />
                  {model.accounts.map(s => (
                    <circle key={`ch-${s.accountId}`} cx={xFor(activeIdx)} cy={yFor(s.values[activeIdx])} r={3.5} fill={colorFor(s.accountId)} stroke="#fff" strokeWidth="1.5" />
                  ))}
                  {model.cash && (
                    <circle cx={xFor(activeIdx)} cy={yFor(model.cash[activeIdx])} r={3.5} fill={CASH_COLOR} stroke="#fff" strokeWidth="1.5" />
                  )}
                </g>
              )}
              {/* Markers: lowest / first-negative / first-below-floor */}
              {markers.map(m => {
                const s = model.accounts.find(a => a.accountId === m.accountId)
                const cy = yFor(s?.values[m.idx] ?? 0)
                const cx = xFor(m.idx)
                return (
                  <g key={m.key}>
                    <line x1={cx} y1={cy} x2={cx} y2={plotBottom} stroke={m.color} strokeWidth="1" strokeDasharray="4,4" opacity={0.6} />
                    <circle cx={cx} cy={cy} r={5} fill={m.color} stroke="#fff" strokeWidth="1.5" />
                    <circle
                      cx={cx} cy={cy} r={12} fill="transparent" style={{ cursor: 'pointer' }}
                      onPointerEnter={e => { if (e.pointerType === 'mouse') showMarkerTip(m) }}
                      onPointerLeave={e => { if (e.pointerType === 'mouse') setMarkerTip(null) }}
                      onClick={e => {
                        e.stopPropagation()
                        setMarkerTip(prev =>
                          prev && prev.x === xFor(m.idx) && prev.name === m.accountName && prev.kind === MARKER_KIND_LABEL[m.kind]
                            ? null
                            : ({ x: xFor(m.idx), y: cy, name: m.accountName, kind: MARKER_KIND_LABEL[m.kind], date: days[m.idx], balance: s?.values[m.idx] ?? 0 })
                        )
                      }}
                    />
                  </g>
                )
              })}
            </svg>

            {/* Marker hover/tap label */}
            {markerTip && (
              <div
                className="absolute z-10 pointer-events-none bg-white border border-gray-200 rounded-md shadow-md px-2.5 py-1.5 text-xs"
                style={{
                  left: Math.min(Math.max(markerTip.x, 4), Math.max(4, W - 140)),
                  top: Math.max(0, markerTip.y - 8),
                  transform: 'translate(-50%, -100%)',
                  whiteSpace: 'nowrap',
                }}
              >
                <div className="font-medium text-gray-900">{markerTip.name} — {markerTip.kind}</div>
                <div className="text-gray-600">{fmtDate(markerTip.date)} · ${markerTip.balance.toFixed(2)}</div>
              </div>
            )}

            {/* Day tooltip (hover or pinned) */}
            {activeIdx !== null && activeDay && (
              <div
                className={`absolute z-10 bg-white border border-gray-200 rounded-lg shadow-lg p-3 text-xs ${pinnedIdx !== null ? '' : 'pointer-events-none'}`}
                style={{
                  top: 8,
                  ...(xFor(activeIdx) > W * 0.6
                    ? { right: Math.max(0, W - xFor(activeIdx)) + 12 }
                    : { left: Math.min(xFor(activeIdx) + 12, W - 24) }),
                  maxWidth: 280,
                }}
              >
                <div className="font-semibold text-gray-900 mb-1.5">{fmtDate(activeDay)}</div>
                {model.accounts.map(s => {
                  const bal = s.values[activeIdx]
                  const floor = showFloors ? s.floor[activeIdx] : null
                  const delta = floor != null ? bal - floor : null
                  return (
                    <div key={`tt-${s.accountId}`} className="flex items-center justify-between gap-2 py-0.5">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="inline-block w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: colorFor(s.accountId) }} />
                        <span className="truncate text-gray-700">{s.name}</span>
                      </span>
                      <span className="text-right whitespace-nowrap">
                        <span className="font-medium text-gray-900">${bal.toFixed(2)}</span>
                        {delta !== null && (
                          <span className={`ml-1 ${delta >= 0 ? 'text-green-600' : 'text-amber-600'}`}>
                            {delta >= 0 ? `+$${delta.toFixed(0)} above min` : `−$${Math.abs(delta).toFixed(0)} below min`}
                          </span>
                        )}
                      </span>
                    </div>
                  )
                })}
                {model.cash && (
                  <div className="flex items-center justify-between gap-2 py-0.5 mt-1 pt-1.5 border-t border-gray-100">
                    <span className="flex items-center gap-1.5">
                      <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ backgroundColor: CASH_COLOR }} />
                      <span className="text-gray-700">Cash on hand</span>
                    </span>
                    <span className="font-medium text-gray-900">${model.cash[activeIdx].toFixed(2)}</span>
                  </div>
                )}
                {activeTxns.length > 0 && (
                  <div className="mt-1.5 pt-1.5 border-t border-gray-100 space-y-0.5">
                    {activeTxns.slice(0, 6).map(t => (
                      <div key={t.id} className="flex items-center justify-between gap-2">
                        <span className="truncate text-gray-600">
                          {t.description} <span className="text-gray-400">· {t.accountName}</span>
                        </span>
                        <span className={`whitespace-nowrap font-medium ${t.amount >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                          {fmtSigned(t.amount)}
                        </span>
                      </div>
                    ))}
                    {activeTxns.length > 6 && (
                      <div className="text-gray-400">+{activeTxns.length - 6} more</div>
                    )}
                  </div>
                )}
                {onOpenInForecast && activeYmd && (
                  <button
                    className="mt-2 text-blue-600 hover:text-blue-800 font-medium"
                    onClick={e => {
                      e.stopPropagation()
                      onOpenInForecast(activeYmd)
                    }}
                  >
                    Open in Forecast →
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default BalanceForecastChart
