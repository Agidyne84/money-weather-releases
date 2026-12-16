import { describe, it, expect } from 'vitest'
import {
  floorAt,
  isCashAccount,
  cashOnHandAt,
  parseYmd,
  FloorAccount,
} from '../../../shared/forecast/floor'

const start = new Date(2025, 0, 1) // Jan 1 2025, local time

const acc = (over: Partial<FloorAccount> = {}): FloorAccount => ({
  id: 'a1',
  type: 'checking',
  ...over,
})

describe('floorAt', () => {
  it('returns null when minBalance is absent or null', () => {
    expect(floorAt(acc(), new Date(2025, 0, 5), start)).toBeNull()
    expect(floorAt(acc({ minBalance: null }), new Date(2025, 0, 5), start)).toBeNull()
  })

  it('returns null when goal is set but minBalance is missing', () => {
    expect(
      floorAt(acc({ goalBalance: 500, goalDate: '2025-06-01' }), new Date(2025, 2, 1), start)
    ).toBeNull()
  })

  it('returns the constant minBalance when no goal is set', () => {
    const a = acc({ minBalance: 100 })
    expect(floorAt(a, new Date(2025, 0, 1), start)).toBe(100)
    expect(floorAt(a, new Date(2026, 5, 15), start)).toBe(100)
  })

  it('interpolates linearly between start and goal date', () => {
    // min 100 on Jan 1 → goal 200 on Jan 11: 10-day ramp, Jan 6 = midpoint
    const a = acc({ minBalance: 100, goalBalance: 200, goalDate: '2025-01-11' })
    expect(floorAt(a, new Date(2025, 0, 6), start)).toBeCloseTo(150)
    expect(floorAt(a, new Date(2025, 0, 2), start)).toBeCloseTo(110)
  })

  it('returns minBalance on or before the forecast start', () => {
    const a = acc({ minBalance: 100, goalBalance: 200, goalDate: '2025-01-11' })
    expect(floorAt(a, new Date(2025, 0, 1), start)).toBe(100)
    expect(floorAt(a, new Date(2024, 11, 31), start)).toBe(100)
  })

  it('returns goalBalance on or after the goal date', () => {
    const a = acc({ minBalance: 100, goalBalance: 200, goalDate: '2025-01-11' })
    expect(floorAt(a, new Date(2025, 0, 11), start)).toBe(200)
    expect(floorAt(a, new Date(2025, 3, 1), start)).toBe(200)
  })

  it('returns goalBalance immediately when goal date <= forecast start', () => {
    const before = acc({ minBalance: 100, goalBalance: 200, goalDate: '2024-12-31' })
    expect(floorAt(before, new Date(2025, 0, 1), start)).toBe(200)
    const sameDay = acc({ minBalance: 100, goalBalance: 200, goalDate: '2025-01-01' })
    expect(floorAt(sameDay, new Date(2025, 0, 1), start)).toBe(200)
  })

  it('supports negative values (credit account floors)', () => {
    const a = acc({ type: 'credit', minBalance: -500 })
    expect(floorAt(a, new Date(2025, 0, 5), start)).toBe(-500)
    const ramp = acc({ type: 'credit', minBalance: -500, goalBalance: -100, goalDate: '2025-01-11' })
    expect(floorAt(ramp, new Date(2025, 0, 6), start)).toBeCloseTo(-300)
  })

  it('compares by calendar day, ignoring time-of-day', () => {
    const a = acc({ minBalance: 100, goalBalance: 200, goalDate: '2025-01-11' })
    const noon = new Date(2025, 0, 6, 12, 30, 0)
    const midnight = new Date(2025, 0, 6, 0, 0, 0)
    expect(floorAt(a, noon, start)).toBe(floorAt(a, midnight, start))
  })
})

describe('parseYmd', () => {
  it('parses to local-time midnight, not UTC', () => {
    const d = parseYmd('2025-01-15')
    expect(d.getFullYear()).toBe(2025)
    expect(d.getMonth()).toBe(0)
    expect(d.getDate()).toBe(15)
    expect(d.getHours()).toBe(0)
    expect(d.getMinutes()).toBe(0)
    expect(d.getTime()).toBe(new Date(2025, 0, 15).getTime())
  })
})

describe('isCashAccount', () => {
  it('defaults checking and savings to cash', () => {
    expect(isCashAccount(acc({ type: 'checking' }))).toBe(true)
    expect(isCashAccount(acc({ type: 'savings' }))).toBe(true)
  })

  it('defaults credit and investment to non-cash', () => {
    expect(isCashAccount(acc({ type: 'credit' }))).toBe(false)
    expect(isCashAccount(acc({ type: 'investment' }))).toBe(false)
  })

  it('honors the explicit countAsCash override', () => {
    expect(isCashAccount(acc({ type: 'credit', countAsCash: true }))).toBe(true)
    expect(isCashAccount(acc({ type: 'checking', countAsCash: false }))).toBe(false)
  })
})

describe('cashOnHandAt', () => {
  it('sums balance minus floor over cash accounts, unclamped', () => {
    const accounts: FloorAccount[] = [
      acc({ id: 'chk', type: 'checking', minBalance: 100 }),
      acc({ id: 'sav', type: 'savings' }), // no floor → counts in full
      acc({ id: 'cc', type: 'credit', minBalance: -500 }), // not cash → skipped
    ]
    const balances = [
      { accountId: 'chk', balance: 50 }, // below floor → contributes -50
      { accountId: 'sav', balance: 1000 },
      { accountId: 'cc', balance: -200 },
    ]
    expect(cashOnHandAt(accounts, balances, new Date(2025, 0, 1), start)).toBe(950)
  })

  it('treats missing balance rows as 0', () => {
    const accounts: FloorAccount[] = [acc({ id: 'chk', type: 'checking', minBalance: 10 })]
    expect(cashOnHandAt(accounts, [], new Date(2025, 0, 1), start)).toBe(-10)
  })
})
