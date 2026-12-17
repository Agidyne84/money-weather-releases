import React from 'react'

export interface MonthSeries {
  label: string
  values: number[] // cumulative spend through each day of month (index 0 = day 1)
  isCurrent: boolean
}

interface Props {
  series: MonthSeries[]
  height?: number
  /** Total monthly budgeted spending — drawn as a dashed red target line. */
  budget?: number
}

const PREV_COLORS = ['#A78BFA', '#F472B6', '#FBBF24', '#34D399', '#FB923C', '#94A3B8']
const CURRENT_COLOR = '#2563EB'

/**
 * Cumulative month-over-month spending comparison. The current month is a
 * line; each previous month is a filled 2D area. X axis = day of month.
 */
const MonthCompareChart: React.FC<Props> = ({ series, height = 320, budget }) => {
  if (!series.length || series.every(s => s.values.length === 0)) {
    return (
      <div className="h-64 flex items-center justify-center bg-gray-50 rounded-lg">
        <p className="text-gray-500">No spending data</p>
      </div>
    )
  }

  const prevSeries = series.filter(s => !s.isCurrent)
  const current = series.find(s => s.isCurrent)
  const colors = new Map<MonthSeries, string>()
  prevSeries.forEach((s, i) => colors.set(s, PREV_COLORS[i % PREV_COLORS.length]))
  if (current) colors.set(current, CURRENT_COLOR)

  const showBudget = (budget ?? 0) > 0
  const maxDays = Math.max(...series.map(s => s.values.length), 1)
  const maxVal = Math.max(...series.flatMap(s => s.values), 0, showBudget ? (budget as number) : 0)
  const yMin = 0
  let yMax = maxVal
  const pad = (yMax - yMin) * 0.05 || 10
  yMax += pad
  const yRange = yMax - yMin || 1

  const PL = 56, PR = 16, PT = 16, PB = 40
  const W = 1000, H = 400
  const pw = W - PL - PR, ph = H - PT - PB
  const xFor = (day: number) => PL + (day / Math.max(maxDays - 1, 1)) * pw // day is 0-indexed
  const yFor = (v: number) => PT + ph - ((v - yMin) / yRange) * ph

  const fmt = (n: number) => Math.abs(n) >= 1000 ? `$${(n / 1000).toFixed(1)}k` : `$${n.toFixed(0)}`
  const yTicks = Array.from({ length: 6 }, (_, i) => yMin + i * (yRange / 5))

  const xTicks = Array.from({ length: maxDays }, (_, i) => i)
    .filter(i => maxDays <= 15 || i % 3 === 0 || i === maxDays - 1)

  const lineFor = (s: MonthSeries) =>
    s.values.map((v, i) => `${xFor(i)},${yFor(v)}`).join(' ')

  const areaFor = (s: MonthSeries) =>
    `${xFor(0)},${yFor(yMin)} ` +
    s.values.map((v, i) => `${xFor(i)},${yFor(v)}`).join(' ') +
    ` ${xFor(s.values.length - 1)},${yFor(yMin)}`

  return (
    <div className="w-full">
      {/* Legend */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3">
        {prevSeries.map(s => (
          <span key={s.label} className="flex items-center gap-1.5 text-xs text-gray-600">
            <span className="w-3 h-3 rounded-sm inline-block" style={{ backgroundColor: colors.get(s) }} />
            {s.label}
          </span>
        ))}
        {current && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-gray-800">
            <span className="w-3 h-1 inline-block" style={{ backgroundColor: CURRENT_COLOR }} />
            {current.label}
          </span>
        )}
        {showBudget && (
          <span className="flex items-center gap-1.5 text-xs text-gray-600">
            <svg className="w-4 h-2 inline-block" viewBox="0 0 16 4">
              <line x1="0" y1="2" x2="16" y2="2" stroke="#DC2626" strokeWidth="2" strokeDasharray="4 3" />
            </svg>
            Monthly budget
          </span>
        )}
      </div>

      <div style={{ height }}>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="none">
          {/* Y grid */}
          {yTicks.map((t, i) => (
            <g key={`y${i}`}>
              <line x1={PL} y1={yFor(t)} x2={W - PR} y2={yFor(t)} stroke="#E5E7EB" strokeWidth="1" />
              <text x={PL - 6} y={yFor(t)} textAnchor="end" dominantBaseline="middle" fontSize="12" fill="#6B7280">{fmt(t)}</text>
            </g>
          ))}
          {/* X grid + day-of-month labels */}
          {xTicks.map(i => (
            <g key={`x${i}`}>
              <line x1={xFor(i)} y1={PT} x2={xFor(i)} y2={H - PB} stroke="#E5E7EB" strokeWidth="1" />
              <text x={xFor(i)} y={H - PB + 16} textAnchor="middle" fontSize="11" fill="#6B7280">
                {i + 1}
              </text>
            </g>
          ))}
          {/* Previous months as 2D areas */}
          {prevSeries.map(s => (
            <g key={s.label}>
              <polygon points={areaFor(s)} fill={colors.get(s)} opacity={0.25} />
              <polyline points={lineFor(s)} fill="none" stroke={colors.get(s)} strokeWidth="1.5" opacity={0.8} />
            </g>
          ))}
          {/* Monthly budget target line — above the areas, below the current-month line */}
          {showBudget && (
            <g>
              <line
                x1={PL}
                y1={yFor(budget as number)}
                x2={W - PR}
                y2={yFor(budget as number)}
                stroke="#DC2626"
                strokeWidth="2"
                strokeDasharray="6 5"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={W - PR - 4}
                y={yFor(budget as number) - 6}
                textAnchor="end"
                fontSize="12"
                fill="#DC2626"
              >
                Budget {fmt(budget as number)}
              </text>
            </g>
          )}
          {/* Current month as a line */}
          {current && current.values.length > 0 && (
            <g>
              <polyline points={lineFor(current)} fill="none" stroke={CURRENT_COLOR} strokeWidth="3" />
              <circle
                cx={xFor(current.values.length - 1)}
                cy={yFor(current.values[current.values.length - 1])}
                r={5}
                fill={CURRENT_COLOR}
                stroke="white"
                strokeWidth="2"
              />
            </g>
          )}
        </svg>
      </div>
    </div>
  )
}

export default MonthCompareChart
