import { describe, it, expect } from 'vitest'
import {
  isCategoryFlexible,
  presetInclude,
} from '../../../client/src/utils/forecastModel'
import {
  detectMarkers,
  nearestIndex,
} from '../../../client/src/components/analytics/balanceChartMath'

const cat = (id: string, over: any = {}): any => ({
  id,
  name: id,
  color: '#000',
  isFlexible: false,
  ...over,
})

describe('isCategoryFlexible', () => {
  const categories = [
    cat('rigid'),
    cat('flex', { isFlexible: true }),
    cat('child-of-flex', { parentId: 'flex' }),
    cat('child-of-rigid', { parentId: 'rigid' }),
    cat('child-overrides', { parentId: 'flex', isFlexible: false }),
  ]

  it('returns false for missing/unknown category', () => {
    expect(isCategoryFlexible(categories, undefined)).toBe(false)
    expect(isCategoryFlexible(categories, 'nope')).toBe(false)
  })

  it('returns true when the category itself is flexible', () => {
    expect(isCategoryFlexible(categories, 'flex')).toBe(true)
  })

  it('inherits flexibility from the parent category', () => {
    expect(isCategoryFlexible(categories, 'child-of-flex')).toBe(true)
    expect(isCategoryFlexible(categories, 'child-of-rigid')).toBe(false)
  })
})

describe('presetInclude', () => {
  const categories = [
    cat('rent'),                       // rigid
    cat('fun', { isFlexible: true }),  // flexible
    cat('dining', { parentId: 'fun' }),// flexible via parent
  ]

  it("'all' returns undefined (no filtering)", () => {
    expect(presetInclude('all', categories)).toBeUndefined()
  })

  it("'recurring' keeps only recurring items", () => {
    const include = presetInclude('recurring', categories)!
    expect(include({ type: 'expense', categoryId: 'rent' }, 'recurring')).toBe(true)
    expect(include({ type: 'expense', categoryId: 'rent' }, 'oneTime')).toBe(false)
  })

  it("'essentials' drops expenses in flexible categories only", () => {
    const include = presetInclude('essentials', categories)!
    // expense in flexible category → dropped
    expect(include({ type: 'expense', categoryId: 'fun' }, 'recurring')).toBe(false)
    // expense in flexible-by-parent category → dropped
    expect(include({ type: 'expense', categoryId: 'dining' }, 'oneTime')).toBe(false)
    // expense in rigid category → kept
    expect(include({ type: 'expense', categoryId: 'rent' }, 'recurring')).toBe(true)
    // income in flexible category → kept (only expenses are filtered)
    expect(include({ type: 'income', categoryId: 'fun' }, 'recurring')).toBe(true)
    // uncategorized expense → kept
    expect(include({ type: 'expense' }, 'oneTime')).toBe(true)
  })
})

describe('detectMarkers', () => {
  it('finds the lowest point and first negative day', () => {
    const m = detectMarkers([100, 50, -20, -5, 10])
    expect(m.lowestIdx).toBe(2)
    expect(m.firstNegativeIdx).toBe(2)
    expect(m.firstBelowFloorIdx).toBeNull()
  })

  it('finds the first day below the floor', () => {
    const floor = [null, 40, 40, 40]
    const m = detectMarkers([100, 50, 45, 30], floor)
    expect(m.firstBelowFloorIdx).toBe(3)
    expect(m.firstNegativeIdx).toBeNull()
    expect(m.lowestIdx).toBe(3)
  })

  it('ignores days where the floor is null', () => {
    const m = detectMarkers([5, 100], [null, 200])
    expect(m.firstBelowFloorIdx).toBe(1)
  })

  it('never reports markers for an all-positive no-floor series', () => {
    const m = detectMarkers([10, 20, 15])
    expect(m.lowestIdx).toBe(0)
    expect(m.firstNegativeIdx).toBeNull()
    expect(m.firstBelowFloorIdx).toBeNull()
  })
})

describe('nearestIndex', () => {
  it('snaps pixels to the nearest day index and clamps', () => {
    // 11 points over 100px → 10px per index
    expect(nearestIndex(0, 0, 100, 11)).toBe(0)
    expect(nearestIndex(54, 0, 100, 11)).toBe(5)
    expect(nearestIndex(500, 0, 100, 11)).toBe(10)
    expect(nearestIndex(-20, 0, 100, 11)).toBe(0)
  })

  it('returns 0 for degenerate inputs', () => {
    expect(nearestIndex(50, 0, 0, 11)).toBe(0)
    expect(nearestIndex(50, 0, 100, 1)).toBe(0)
  })
})
