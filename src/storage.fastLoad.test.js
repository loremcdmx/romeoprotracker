import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE_KEY } from './cacheConfig.js'
import { expandPosts, mergeRecentIntoCompact } from './storage.js'

const MIN = 60 * 1000

function makeCompact(ids, { baseTs = 1000 } = {}) {
  return {
    avatars: ['/img/a.png'],
    authors: ['Romeopro', 'Other'],
    regData: ['2020'],
    posts: ids.map((id, idx) => ({
      i: String(id),
      a: idx % 2,
      t: baseTs + idx * 10,
      l: idx + 1,
      x: `post ${id}`,
      v: 0,
      g: 0,
    })),
  }
}

function makeRecent(ids, { totalPosts = ids.length, totalAuthors = 42, baseTs = 1000, topPosts = [] } = {}) {
  return {
    version: 1,
    totalPosts,
    totalAuthors,
    tailStartId: String(ids[0]),
    avatars: ['/img/a.png', '/img/new.png'],
    authors: ['Romeopro', 'NewUser'],
    regData: ['2020', '2026'],
    posts: ids.map((id, idx) => ({
      i: String(id),
      a: idx === ids.length - 1 ? 1 : 0,
      t: baseTs + idx * 10,
      l: idx + 5,
      x: `recent ${id}`,
      v: idx === ids.length - 1 ? 1 : 0,
      g: idx === ids.length - 1 ? 1 : 0,
    })),
    topPosts,
  }
}

async function loadStorage() {
  vi.resetModules()
  vi.stubEnv('MODE', 'production')
  return import('./storage.js')
}

function slowFetch(route) {
  const log = []
  const fetchSpy = vi.fn((url, init) => {
    const href = String(url)
    const entry = { href, aborted: false, done: false }
    log.push(entry)
    const { delay = 0, body, fail = false, status = 200 } = route(href)
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        entry.aborted = true
        reject(new DOMException('aborted', 'AbortError'))
      })
      setTimeout(() => {
        entry.done = true
        if (fail || status >= 400) {
          resolve({ ok: false, status: fail ? 500 : status, statusText: 'err', json: async () => ({}) })
        } else {
          resolve({ ok: true, status: 200, json: async () => body })
        }
      }, delay)
    })
  })
  return { fetchSpy, log }
}

async function settle(promise, limitMs = 30_000) {
  let outcome = null
  promise.then((value) => { outcome = { ok: true, value } }, (error) => { outcome = { ok: false, error } })
  const startedAt = Date.now()
  while (!outcome && Date.now() - startedAt < limitMs) {
    await vi.advanceTimersByTimeAsync(25)
  }
  return { outcome, elapsed: Date.now() - startedAt }
}

const isRaw = (href) => href.includes('raw.githubusercontent.com')
const isMeta = (href) => href.endsWith('/meta.json')
const isRecent = (href) => href.endsWith('/posts.recent.json')
const isHeavy = (href) => href.endsWith('/posts.min.json')

describe('mergeRecentIntoCompact', () => {
  it('merges overlapping tail and new posts while remapping dictionaries', () => {
    const base = makeCompact(['1', '2', '3', '4', '5'])
    const recent = makeRecent(['4', '5', '6', '7'], { totalPosts: 7, baseTs: 1030 })
    const merged = mergeRecentIntoCompact(base, recent, { totalPosts: 7 })

    expect(merged).not.toBeNull()
    expect(merged.posts.map((p) => p.i)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    const expanded = expandPosts(merged)
    expect(expanded[0].text).toBe('post 1')
    expect(expanded[6].author).toBe('NewUser')
    expect(expanded[6].avatar).toBe('https://forum.gipsyteam.com/img/new.png')
    expect(expanded[6].regData).toBe('2026')
    expect(expanded[3].likes).toBe(5) // refreshed tail post
  })

  it('returns null when tailStartId is absent or totalPosts mismatches (forces full fallback)', () => {
    const base = makeCompact(['1', '2', '3'])
    const gapRecent = makeRecent(['10', '11'], { totalPosts: 11 })
    expect(mergeRecentIntoCompact(base, gapRecent, { totalPosts: 11 })).toBeNull()

    const prunedRecent = makeRecent(['2', '3', '4'], { totalPosts: 5 })
    expect(mergeRecentIntoCompact(base, prunedRecent, { totalPosts: 5 })).toBeNull()

    const mismatchMeta = makeRecent(['2', '3', '4'], { totalPosts: 4 })
    expect(mergeRecentIntoCompact(base, mismatchMeta, { totalPosts: 5 })).toBeNull()
  })
})

describe('fast loading: SWR, progressive bootstrap, and delta merges', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  const BASE = {
    lastUpdated: '2026-12-04T10:00:00.000Z',
    postsChangedAt: '2026-12-04T10:00:00.000Z',
    lastScrapeRun: '2026-12-04T10:00:00.000Z',
    totalPosts: 5,
    totalTournaments: 100,
    bankroll: 50000,
    brHistory: [],
    recentCount: 3,
  }
  const AHEAD = {
    ...BASE,
    lastUpdated: '2026-12-04T10:15:00.000Z',
    postsChangedAt: '2026-12-04T10:15:00.000Z',
    lastScrapeRun: '2026-12-04T10:15:00.000Z',
    totalPosts: 7,
    recentCount: 4,
  }

  it('SWR: returning visitor with stale cache renders immediately and delta-updates via onFresher without downloading posts.min.json', async () => {
    const { fetchPublicData } = await loadStorage()
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      ts: Date.now() - 10 * MIN,
      compact: makeCompact(['1', '2', '3', '4', '5']),
      meta: BASE,
      source: 'cached',
    }))

    const { fetchSpy, log } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 300 : 50, body: raw ? AHEAD : BASE }
      if (isRecent(href)) return { delay: 150, body: makeRecent(['4', '5', '6', '7'], { totalPosts: 7, baseTs: 1030 }) }
      return { delay: 5000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
    expect(outcome.ok).toBe(true)
    expect(elapsed).toBeLessThan(50)
    expect(outcome.value.posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5'])
    expect(onFresher).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2500)

    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    expect(log.some((e) => isHeavy(e.href))).toBe(false)
    expect(log.some((e) => isRecent(e.href) && isRaw(e.href))).toBe(true)
  })

  it('progressive cold load: resolves immediately from posts.recent.json, hydrates full archive + raw delta without raw posts.min.json', async () => {
    const { fetchPublicData } = await loadStorage()
    const { fetchSpy, log } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 200 : 20, body: raw ? AHEAD : BASE }
      if (isRecent(href)) {
        return raw
          ? { delay: 120, body: makeRecent(['4', '5', '6', '7'], { totalPosts: 7, totalAuthors: 99, baseTs: 1030 }) }
          : { delay: 30, body: makeRecent(['3', '4', '5'], { totalPosts: 5, totalAuthors: 95, baseTs: 1020 }) }
      }
      if (isHeavy(href)) {
        return raw
          ? { delay: 10_000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
          : { delay: 400, body: makeCompact(['1', '2', '3', '4', '5']) }
      }
      return { status: 404 }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher, progressive: true }))

    expect(outcome.ok).toBe(true)
    expect(elapsed).toBeLessThan(200)
    expect(outcome.value.partial).toBe(true)
    expect(outcome.value.totalAuthors).toBe(95)
    expect(outcome.value.posts.map((p) => p.id)).toEqual(['3', '4', '5'])
    expect(onFresher).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)

    expect(onFresher).toHaveBeenCalledTimes(1)
    const hydrated = onFresher.mock.calls[0][0]
    expect(hydrated.partial).toBeFalsy()
    expect(hydrated.posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    expect(hydrated.meta.totalPosts).toBe(7)
    // Same-origin heavy was used for archive, raw heavy (6+ MB uncompressed) was NEVER requested
    expect(log.some((e) => isHeavy(e.href) && !isRaw(e.href))).toBe(true)
    expect(log.some((e) => isHeavy(e.href) && isRaw(e.href))).toBe(false)
  })

  it('cold load with onFresher (no recentCount) does not wait 1400ms settle window once raw meta is known', async () => {
    const { fetchPublicData } = await loadStorage()
    const baseNoRecent = { ...BASE, recentCount: undefined }
    const aheadNoRecent = { ...AHEAD, recentCount: undefined }
    const { fetchSpy } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 180 : 30, body: raw ? aheadNoRecent : baseNoRecent }
      if (raw) return { delay: 5000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
      return { delay: 100, body: makeCompact(['1', '2', '3', '4', '5']) }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher }))
    expect(outcome.ok).toBe(true)
    // Finished right after raw meta arrived (180ms), NOT 100ms + 1400ms settle!
    expect(elapsed).toBeLessThan(500)
    expect(outcome.value.posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5'])

    await vi.advanceTimersByTimeAsync(6000)
    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].posts).toHaveLength(7)
  })
})
