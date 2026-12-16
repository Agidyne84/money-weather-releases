// Minimum-balance floor math shared by the forecast engine and cash tools.
// Pure module — no client/server imports.

export interface FloorAccount {
  id: string
  type: string
  minBalance?: number | null
  goalBalance?: number | null
  goalDate?: string | null
  countAsCash?: boolean | null
}

/** Parse a YYYY-MM-DD string into a local-time-midnight Date (NOT UTC). */
export function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}

/** Calendar-day ordinal for comparisons that ignore time-of-day. */
function dayOrdinal(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
}

/**
 * The account's minimum-balance floor on `date`, or null when the account
 * has no floor. A floor requires minBalance; goalBalance/goalDate optionally
 * ramp the floor from minBalance (at forecastStart) up/down to goalBalance
 * on goalDate via linear per-day interpolation.
 */
export function floorAt(acc: FloorAccount, date: Date, forecastStart: Date): number | null {
  const min = acc.minBalance
  if (min == null) return null
  const goal = acc.goalBalance
  const goalDate = acc.goalDate
  if (goal == null || !goalDate) return min

  const start = dayOrdinal(forecastStart)
  const goalDay = dayOrdinal(parseYmd(goalDate))
  const cur = dayOrdinal(date)

  if (goalDay <= start) return goal
  if (cur <= start) return min
  if (cur >= goalDay) return goal
  const frac = (cur - start) / (goalDay - start)
  return min + (goal - min) * frac
}

/** Whether an account counts as spendable cash (explicit override or by type). */
export function isCashAccount(acc: FloorAccount): boolean {
  return acc.countAsCash ?? (acc.type === 'checking' || acc.type === 'savings')
}

/**
 * Spendable cash on `date`: sum over cash accounts of balance minus the
 * account's floor. Deliberately NOT clamped — an account below its floor
 * reduces the total.
 */
export function cashOnHandAt(
  accounts: FloorAccount[],
  balances: { accountId: string; balance: number }[],
  date: Date,
  forecastStart: Date
): number {
  const balanceById = new Map(balances.map(b => [b.accountId, b.balance]))
  let total = 0
  for (const acc of accounts) {
    if (!isCashAccount(acc)) continue
    const balance = balanceById.get(acc.id) ?? 0
    const floor = floorAt(acc, date, forecastStart)
    total += balance - (floor ?? 0)
  }
  return total
}
