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
// (and with them the chart geometry); a changed history, or a new 10-minute bucket, must.

const BUCKET_MS = 600000
// One minute into a 10-minute bucket.
const T0 = Math.floor(Date.UTC(2026, 10, 16, 12) / BUCKET_MS) * BUCKET_MS + 60000
const DAY = 86400

function makeMeta({ bump = 0, updated = 'u1' } = {}) {
  const now = T0 / 1000
  // A is 3 minutes inside the 7-day window at T0: it leaves the week window 3 minutes later.
  const stamps = [now - 7 * DAY + 180, now - 3 * DAY, now - DAY, now - 3600]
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

  describe('10-minute bucket', () => {
    it('reuses inside the bucket (the week window may lag), rebuilds after its boundary (the window moves)', async () => {
      const meta = makeMeta()
      await mount(meta, { period: 'week' })
      // A (3 minutes inside the window) plus three later sessions are plotted.
      const before = linePath()
      const built = marathonGeomBuilds.count

      // +5 minutes: A is now outside the 7-day window, but still inside the same bucket (1 + 5 < 10 minutes).
      vi.setSystemTime(T0 + 5 * 60000)
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(marathonGeomBuilds.count).toBe(built)
      expect(linePath()).toBe(before)

      // +10 minutes: the next bucket. The same equal payload now rebuilds and the window drops A.
      vi.setSystemTime(T0 + 10 * 60000)
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(marathonGeomBuilds.count).toBeGreaterThan(built)
      expect(linePath()).not.toBe(before)
    })

    it('the first payload on the far side of the boundary rebuilds even if the previous one was a minute earlier', async () => {
      const meta = makeMeta()
      await mount(meta, { period: 'week' })
      const built = marathonGeomBuilds.count
      vi.setSystemTime(T0 + 8 * 60000 + 59000)   // last second of the bucket
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      expect(marathonGeomBuilds.count).toBe(built)
      vi.setSystemTime(T0 + 9 * 60000)           // first second of the next bucket
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(marathonGeomBuilds.count).toBeGreaterThan(built)
    })
  })

  describe('tooltip', () => {
    const openTip = () => {
      const markers = document.querySelectorAll('.marathon-chart [data-start][data-end]')
      fireEvent.mouseEnter(markers[markers.length - 1])
      expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
    }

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

    it('a re-render without a payload never swaps the points, also past the bucket boundary (theme switch)', async () => {
      // After an equal payload the first array is kept while a newer equal one exists.
      // Only the next payload may replace it: an unrelated re-render must not close the
      // tooltip or move the week window, exactly as before the optimization.
      const meta = makeMeta()
      await mount(meta, { period: 'week' })
      await deliver(clone(meta, { lastUpdated: 'u2' }))
      openTip()
      const before = linePath()

      vi.setSystemTime(T0 + 11 * 60000)
      fireEvent.click(document.querySelector('.theme-toggle'))

      expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
      expect(linePath()).toBe(before)

      // The next payload on the far side of the boundary still moves the window.
      await deliver(clone(meta, { lastUpdated: 'u3' }))
      expect(linePath()).not.toBe(before)
    })
  })
})
