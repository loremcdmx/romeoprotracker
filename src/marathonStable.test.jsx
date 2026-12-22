import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import App, { marathonGeomBuilds } from './App.jsx'
import { fetchPublicData } from './storage.js'
import * as monthsModule from './marathonMonths.js'

vi.mock('./storage.js', () => ({ fetchPublicData: vi.fn() }))
vi.mock('@vercel/analytics/react', () => ({ Analytics: () => null }))
const monthGroupCalls = { count: 0 }
vi.mock('./marathonMonths.js', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, groupMarathonMonths: (...args) => { monthGroupCalls.count++; return real.groupMarathonMonths(...args) } }
})

// O2-P2: a payload whose bankroll history is unchanged must not rebuild the marathon chart points
// (and with them the chart geometry); a changed history, or a clock move that changes what the
// week/month window or the partial-month marker shows, must.

const BUCKET_MS = 600000
// One minute into a 10-minute bucket.
const T0 = Math.floor(Date.UTC(2026, 10, 16, 12) / BUCKET_MS) * BUCKET_MS + 60000
const DAY = 86400

function makeMeta({ bump = 0, updated = 'u1', stamps: given } = {}) {
  const now = T0 / 1000
  // A is 3 minutes inside the 7-day window at T0: it leaves the week window 3 minutes later.
  const stamps = given || [now - 7 * DAY + 180, now - 3 * DAY, now - DAY, now - 3600]
  let br = 10000
  const brHistory = stamps.map((timestamp, i) => {
    const result = (i % 2 ? -1500 : 2500) + (i === 3 ? bump : 0)
    br += result
    return {
      id: `s${i}`, timestamp, date: `D${i}`, brAfter: br, brBefore: br - result, sessionResult: result,
      tournaments: 100, totalTournaments: 100 * (i + 1), text: `Session ${i}`, url: `https://example.com/s${i}`,
    }
  })
  return { startBankroll: 10000, bankroll: br, totalTournaments: 400, brHistory, lastUpdated: updated, totalPosts: 4 }
}
// No point is near a window edge at T0 or in the next hours: 20 days, 3 days, 1 day, 1 hour old.
const calmStamps = () => { const now = T0 / 1000; return [now - 20 * DAY, now - 3 * DAY, now - DAY, now - 3600] }
const clone = (meta, patch = {}) => ({ ...JSON.parse(JSON.stringify(meta)), ...patch })

async function deliver(meta, extra = {}) {
  fetchPublicData.mockResolvedValue({ posts: [], meta, leaderboards: null, ...extra })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

async function mount(meta, { period = 'all', grouping = 'sessions', payload = {} } = {}) {
  localStorage.setItem('rpt_lang', 'ru')
  localStorage.setItem('rpt_chart_period', period)
  localStorage.setItem('rpt_marathon_grouping', grouping)
  fetchPublicData.mockResolvedValue({ posts: [], meta, leaderboards: null, ...payload })
  render(<App />)
  await screen.findByTestId('pace-widget')
  // Let the load settle before a test hovers or counts: a hover right after the mount is
  // lost in about 1.5 % of attempts when async work from the load is still pending.
  await act(async () => {})
}

// The plotted line: the START point of the week window replaces A, so the marker count alone does not move.
const linePath = () => document.querySelector('.mc-line-main').getAttribute('d')
const minutes = n => T0 + n * 60000
// The period toggle of the pace widget drives the same period as the chart: week, month, all.
const switchPeriod = async key => {
  const button = document.querySelectorAll('.pace-periods .mc-period')[['week', 'month', 'all'].indexOf(key)]
  await act(async () => { fireEvent.click(button) })
}
const openTip = () => {
  const markers = document.querySelectorAll('.marathon-chart [data-start][data-end]')
  fireEvent.mouseEnter(markers[markers.length - 1])
  expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
}

describe('marathon chart points stay stable across equal payloads', () => {
  beforeEach(() => {
    localStorage.clear()
    fetchPublicData.mockReset()
    marathonGeomBuilds.count = 0
    monthGroupCalls.count = 0
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('a theme switch recolours the line without re-running the geometry', async () => {
    await mount(makeMeta())
    const colours = () => [...document.querySelectorAll('#mcLineGrad stop')].map(n => n.getAttribute('stop-color'))
    const offsets = () => [...document.querySelectorAll('#mcLineGrad stop')].map(n => n.getAttribute('offset'))
    const built = marathonGeomBuilds.count
    const dark = colours()
    const darkOffsets = offsets()
    expect(new Set(dark)).toEqual(new Set(['#76d982', '#ff665d']))

    await act(async () => { fireEvent.click(document.querySelector('.theme-toggle')) })
    expect(colours()).toEqual(dark.map(c => (c === '#76d982' ? '#2e8b3a' : '#c8362e')))
    expect(offsets()).toEqual(darkOffsets)

    await act(async () => { fireEvent.click(document.querySelector('.theme-toggle')) })
    expect(colours()).toEqual(dark)
    expect(marathonGeomBuilds.count).toBe(built)
  })

  it('a deep-cloned meta with the same history does not rebuild the geometry; a changed point does', async () => {
    const meta = makeMeta()
    await mount(meta)
    const built = marathonGeomBuilds.count
    expect(built).toBeGreaterThan(0)
    await deliver(clone(meta, { lastUpdated: 'u2' }))
    expect(marathonGeomBuilds.count).toBe(built)
    await deliver(clone(meta, { lastUpdated: 'u3' }))
    expect(marathonGeomBuilds.count).toBe(built)
    await deliver(makeMeta({ bump: 700, updated: 'u4' }))
    expect(marathonGeomBuilds.count).toBeGreaterThan(built)
  })

  it('holds under StrictMode double rendering (the ref written during render is idempotent)', async () => {
    const meta = makeMeta()
    localStorage.setItem('rpt_lang', 'ru')
    fetchPublicData.mockResolvedValue({ posts: [], meta, leaderboards: null })
    render(<StrictMode><App /></StrictMode>)
    await screen.findByTestId('pace-widget')
    const built = marathonGeomBuilds.count
    await deliver(clone(meta, { lastUpdated: 'u2' }))
    await deliver(clone(meta, { lastUpdated: 'u3' }))
    expect(marathonGeomBuilds.count).toBe(built)
    await deliver(makeMeta({ bump: 700, updated: 'u4' }))
    expect(marathonGeomBuilds.count).toBeGreaterThan(built)
  })

  it('cold bootstrap payload followed by the full payload with the same history builds the geometry once', async () => {
    const meta = makeMeta()
    await mount(meta, { payload: { partial: true } })
    const built = marathonGeomBuilds.count
    expect(built).toBeGreaterThan(0)
    await deliver(clone(meta, { lastUpdated: 'u2' }), { partial: false })
    expect(marathonGeomBuilds.count).toBe(built)
  })

  it('the monthly grouping is not regrouped by an equal payload, and is by a changed one', async () => {
    const meta = makeMeta()
    await mount(meta, { grouping: 'months' })
    expect(screen.getByTestId('marathon-monthly-chart')).toBeInTheDocument()
    const grouped = monthGroupCalls.count
    expect(grouped).toBeGreaterThan(0)
    await deliver(clone(meta, { lastUpdated: 'u2' }))
    expect(monthGroupCalls.count).toBe(grouped)
    await deliver(makeMeta({ bump: 700, updated: 'u3' }))
    expect(monthGroupCalls.count).toBeGreaterThan(grouped)
  })

  it('a change in any drawn field of one point is a change (rooms, text, result)', async () => {
    const meta = makeMeta()
    await mount(meta)
    let built = marathonGeomBuilds.count
    for (const edit of [
      m => { m.brHistory[1].rooms = { before: { gg: 1 }, after: { gg: 2 } } },
      m => { m.brHistory[2].tournaments = 101 },
      m => { m.brHistory[0].timestamp += 60 },
    ]) {
      const next = clone(meta, { lastUpdated: 'x' + built })
      edit(next)
      await deliver(next)
      expect(marathonGeomBuilds.count).toBeGreaterThan(built)
      built = marathonGeomBuilds.count
      await deliver(clone(next, { lastUpdated: 'y' + built }))
      expect(marathonGeomBuilds.count).toBe(built)
      // restore the original history for the next edit
      await deliver(clone(meta, { lastUpdated: 'z' + built }))
      built = marathonGeomBuilds.count
    }
  })

  describe('reuse follows the clock-dependent signature, not a time bucket', () => {
    it('period all, tooltip open: equal payloads 15 min, 61 min and 6 h later change nothing', async () => {
      const meta = makeMeta({ stamps: calmStamps() })
      await mount(meta, { period: 'all' })
      openTip()
      const built = marathonGeomBuilds.count
      expect(built).toBeGreaterThan(0)
      let n = 1
      for (const at of [15, 61, 6 * 60]) {
        vi.setSystemTime(minutes(at))
        await deliver(clone(meta, { lastUpdated: 'u' + (++n) }))
        expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
        expect(marathonGeomBuilds.count).toBe(built)
      }
    })

    it('period week: an equal payload with A still inside changes nothing; the first one after A left recuts at once; the next does nothing', async () => {
      const meta = makeMeta()
      await mount(meta, { period: 'week' })
      const withA = linePath()
      const built = marathonGeomBuilds.count

      vi.setSystemTime(minutes(2))   // A is still inside (it leaves at +3 min)
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(marathonGeomBuilds.count).toBe(built)
      expect(linePath()).toBe(withA)

      vi.setSystemTime(minutes(5))   // A has left; no 10-minute boundary involved (1 + 5 < 10 minutes after the bucket start)
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(marathonGeomBuilds.count).toBeGreaterThan(built)
      expect(linePath()).not.toBe(withA)

      const recut = marathonGeomBuilds.count
      const without = linePath()
      vi.setSystemTime(minutes(25))  // nothing else left a window
      await deliver(clone(meta, { lastUpdated: 'u4' }))
      expect(marathonGeomBuilds.count).toBe(recut)
      expect(linePath()).toBe(without)
    })

    it('the cut is exact: at the very second A is still inside nothing moves, one second later it recuts', async () => {
      const meta = makeMeta()
      await mount(meta, { period: 'week' })
      const built = marathonGeomBuilds.count
      vi.setSystemTime(minutes(3))             // A.timestamp === cutoff: still inside
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(marathonGeomBuilds.count).toBe(built)
      vi.setSystemTime(minutes(3) + 1000)      // one second later A is outside
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(marathonGeomBuilds.count).toBeGreaterThan(built)
    })

    it('a former 10-minute boundary is irrelevant when no point leaves a window', async () => {
      const meta = makeMeta({ stamps: calmStamps() })
      await mount(meta, { period: 'week' })
      const built = marathonGeomBuilds.count
      const before = linePath()
      vi.setSystemTime(minutes(9))    // the next bucket starts at +9 min
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(marathonGeomBuilds.count).toBe(built)
      expect(linePath()).toBe(before)
    })

    it('switching the period between equal payloads shows the right window and does not cause a rebuild later', async () => {
      const meta = makeMeta({ stamps: calmStamps() })
      await mount(meta, { period: 'all' })
      const all = linePath()

      await switchPeriod('week')
      const week = linePath()
      expect(week).not.toBe(all)             // the 20-day-old point is outside the week window
      let built = marathonGeomBuilds.count
      vi.setSystemTime(minutes(20))
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(marathonGeomBuilds.count).toBe(built)
      expect(linePath()).toBe(week)

      await switchPeriod('month')
      const month = linePath()
      expect(month).not.toBe(week)           // the 20-day-old point is inside the 30-day window
      built = marathonGeomBuilds.count
      vi.setSystemTime(minutes(80))
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(marathonGeomBuilds.count).toBe(built)
      expect(linePath()).toBe(month)
    })

    it('the one rare rebuild: a point left a window between the last payload and the period switch', async () => {
      const meta = makeMeta()
      await mount(meta, { period: 'all' })
      vi.setSystemTime(minutes(5))          // A leaves the week window; no payload yet
      await switchPeriod('week')            // the switch itself recuts at the current clock: A is already gone
      const week = linePath()
      let built = marathonGeomBuilds.count
      await deliver(clone(meta, { lastUpdated: 'u2' }))   // the stored signature still says "A inside": rebuilt once, same window
      expect(marathonGeomBuilds.count).toBeGreaterThan(built)
      expect(linePath()).toBe(week)
      built = marathonGeomBuilds.count
      vi.setSystemTime(minutes(30))
      await deliver(clone(meta, { lastUpdated: 'u3' }))   // and never again
      expect(marathonGeomBuilds.count).toBe(built)
    })

    it('monthly grouping: equal payloads 15 and 61 min later do not regroup; one after the Warsaw month changed does', async () => {
      // 2026-11-30 12:00 UTC is 13:00 in Warsaw (November); 2026-12-01 12:00 UTC is December there.
      // No point is near the 7-day or 30-day edge across this day, so only the calendar month moves.
      const nov30 = Date.UTC(2026, 10, 30, 12)
      const stamps = [Date.UTC(2026, 8, 1, 12), Date.UTC(2026, 9, 1, 12), Date.UTC(2026, 9, 5, 12), Date.UTC(2026, 10, 2, 0)].map(ms => ms / 1000)
      const meta = makeMeta({ stamps })
      vi.setSystemTime(nov30)
      await mount(meta, { grouping: 'months', period: 'all' })
      expect(screen.getByTestId('marathon-monthly-chart')).toBeInTheDocument()
      const grouped = monthGroupCalls.count
      expect(grouped).toBeGreaterThan(0)
      const partial = () => document.querySelectorAll('.mc-month-volume.partial').length
      expect(partial()).toBe(1)             // November is the current month

      vi.setSystemTime(nov30 + 15 * 60000)
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      vi.setSystemTime(nov30 + 61 * 60000)
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(monthGroupCalls.count).toBe(grouped)
      expect(partial()).toBe(1)

      vi.setSystemTime(nov30 + 24 * 3600000)   // December 1st in Warsaw
      await deliver(clone(meta, { lastUpdated: 'u4' }))
      expect(monthGroupCalls.count).toBeGreaterThan(grouped)
      expect(partial()).toBe(0)             // the partial marker moved off November
    })
  })

  describe('tooltip', () => {
    it('stays open when a payload changes nothing in the chart', async () => {
      const meta = makeMeta()
      await mount(meta)
      openTip()
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
    })

    it('closes when the chart data changes', async () => {
      const meta = makeMeta()
      await mount(meta)
      openTip()
      await deliver(makeMeta({ bump: 700, updated: 'u2' }))
      expect(document.querySelector('.mc-tooltip')).not.toBeInTheDocument()
    })

    it('a re-render without a payload never swaps the points, also after the clock moved past a window cut (theme switch)', async () => {
      // After an equal payload the first array is kept even when the clock has since moved A out
      // of the week window. Only the next payload may replace it: an unrelated re-render must
      // not close the tooltip or move the window.
      const meta = makeMeta()
      await mount(meta, { period: 'week' })
      vi.setSystemTime(minutes(2))
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      openTip()
      const before = linePath()

      vi.setSystemTime(minutes(11))   // A has left the window since the last payload
      fireEvent.click(document.querySelector('.theme-toggle'))

      expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
      expect(linePath()).toBe(before)

      // The next payload moves the window.
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(linePath()).not.toBe(before)
    })
  })
})
